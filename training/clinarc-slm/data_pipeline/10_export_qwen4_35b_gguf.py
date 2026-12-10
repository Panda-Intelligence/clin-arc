#!/usr/bin/env python3
"""
ClinArc-SLM 35B GGUF Exporter (Qwen4-35B-A3B / qwen4_moe -> Split Backbone + PLE GGUF).

Runs directly on a retained Colab G4/H100/A100 VM (or high-RAM Linux workstation) after
`07_train_enterprise_qwen4_35b_a3b.py` completes:
  1. Streams safetensors shards of `Qwen/Qwen4-35B-A3B-FP8` (or `Qwen/Qwen4-35B-A3B` BF16):
     - Dequantizes any finegrained block-FP8 routed MoE tensors (`[128, 128]` via `*_scale_inv`) to BF16
       so `llama.cpp` can ingest clean unquantized weights without re-downloading a 110 GB BF16 copy.
     - Merges PEFT LoRA adapter deltas `(lora_B @ lora_A) * scaling` in float32 -> target dtype with strict
       100% adapter-pair match verification (fails closed if any adapter pair goes unmatched).
     - Writes clean BF16 safetensors shards + updated `model.safetensors.index.json` + stripped `config.json`.
  2. Clones/updates mainline `llama.cpp` (>= b12969 / PR #33626 `qwen4exp` + `--no-ple` / `--ple-only`),
     compiles `llama-quantize`, and exports:
       - Backbone GGUF (`--no-ple`) quantized to requested quant types (default: `Q4_K_M`, optional `Q8_0`)
       - Standalone PLE N-gram table GGUF (`--ple-only --outtype q8_0`) for zero-VRAM SSD/RAM mmap streaming.
  3. Uploads GGUF artifacts + `GGUF_USAGE.md` to Hugging Face (`--hf-repo`).

Offline verification:
  python3 10_export_qwen4_35b_gguf.py --self-test
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time
from typing import Any


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    print(f"[GGUF-35B {ts}] {msg}", flush=True)


def run_cmd(cmd: list[str], cwd: pathlib.Path | None = None) -> None:
    log(f"$ {' '.join(cmd)}")
    subprocess.run(cmd, cwd=str(cwd) if cwd else None, check=True)


def dequantize_block_fp8(
    weight: Any,
    scale_inv: Any,
    block_size: tuple[int, int] = (128, 128),
) -> Any:
    """
    Dequantizes a finegrained block-FP8 tensor (2D `[M, N]` or 3D `[E, M, N]`) using its
    inverse scale tensor `scale_inv` (`[ceil(M/bm), ceil(N/bn)]` or `[E, ...]`) into `bfloat16`.
    """
    import torch

    bm, bn = int(block_size[0]), int(block_size[1])
    w_f32 = weight.to(torch.float32)
    s_f32 = scale_inv.to(torch.float32)

    if w_f32.ndim == 2:
        m, n = w_f32.shape
        if s_f32.ndim == 0 or (s_f32.ndim == 1 and s_f32.numel() == 1):
            return (w_f32 * s_f32).to(torch.bfloat16)
        s_exp = s_f32.repeat_interleave(bm, dim=0).repeat_interleave(bn, dim=1)[:m, :n]
        return (w_f32 * s_exp).to(torch.bfloat16)

    if w_f32.ndim == 3:
        e, m, n = w_f32.shape
        if s_f32.ndim == 1 and s_f32.shape[0] == e:
            return (w_f32 * s_f32.view(e, 1, 1)).to(torch.bfloat16)
        if s_f32.ndim == 3:
            s_exp = s_f32.repeat_interleave(bm, dim=1).repeat_interleave(bn, dim=2)[:, :m, :n]
            return (w_f32 * s_exp).to(torch.bfloat16)

    raise ValueError(
        f"Unsupported FP8 weight/scale_inv shapes: weight={tuple(w_f32.shape)}, scale_inv={tuple(s_f32.shape)}"
    )


def normalize_peft_base_key(raw_key: str) -> tuple[str, str] | None:
    """
    Maps a PEFT adapter tensor key (e.g. `base_model.model.model.language_model.layers.0.self_attn.q_proj.lora_A.weight`)
    to `(target_weight_key, role)` where `role` is `'A'` or `'B'`.
    Returns `None` for non-LoRA keys.
    """
    key = raw_key
    while key.startswith("base_model.model."):
        key = key[len("base_model.model.") :]
    for suffix, role in (
        (".lora_A.default.weight", "A"),
        (".lora_A.weight", "A"),
        (".lora_B.default.weight", "B"),
        (".lora_B.weight", "B"),
    ):
        if key.endswith(suffix):
            prefix = key[: -len(suffix)]
            return f"{prefix}.weight", role
    return None


def collect_lora_pairs(adapter_dir: pathlib.Path) -> tuple[dict[str, tuple[Any, Any]], float]:
    """
    Loads PEFT LoRA `(lora_A, lora_B)` weight pairs and computes the exact scaling factor
    (`alpha / sqrt(r)` if `use_rslora` else `alpha / r`).
    """
    from safetensors.torch import load_file

    cfg_path = adapter_dir / "adapter_config.json"
    if not cfg_path.exists():
        raise FileNotFoundError(f"Missing adapter_config.json in {adapter_dir}")
    adapter_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    r = int(adapter_cfg.get("r", 32))
    alpha = float(adapter_cfg.get("lora_alpha", 64))
    use_rslora = bool(adapter_cfg.get("use_rslora", False))
    scaling = alpha / math.sqrt(r) if use_rslora else alpha / float(r)

    st_path = adapter_dir / "adapter_model.safetensors"
    if not st_path.exists():
        raise FileNotFoundError(f"Missing adapter_model.safetensors in {adapter_dir}")
    raw_tensors = load_file(str(st_path), device="cpu")

    grouped: dict[str, dict[str, Any]] = {}
    for raw_k, tensor in raw_tensors.items():
        parsed = normalize_peft_base_key(raw_k)
        if parsed is None:
            continue
        target_key, role = parsed
        grouped.setdefault(target_key, {})[role] = tensor

    pairs: dict[str, tuple[Any, Any]] = {}
    for target_key, parts in grouped.items():
        if "A" not in parts or "B" not in parts:
            raise ValueError(f"Incomplete LoRA pair for {target_key}: got keys {sorted(parts.keys())}")
        pairs[target_key] = (parts["A"], parts["B"])
    return pairs, scaling


def _find_matching_base_key(lora_target_key: str, shard_keys: set[str]) -> str | None:
    if lora_target_key in shard_keys:
        return lora_target_key
    if lora_target_key.startswith("model.") and lora_target_key[len("model.") :] in shard_keys:
        return lora_target_key[len("model.") :]
    prefixed = f"model.{lora_target_key}"
    if prefixed in shard_keys:
        return prefixed
    return None


def copy_tokenizer_and_aux_files(base_snapshot_dir: pathlib.Path, adapter_dir: pathlib.Path, out_dir: pathlib.Path) -> None:
    """Copies tokenizer, tiktoken, custom remote-code modules, and config aux files (preferring adapter_dir)."""
    aux_files = [
        "tokenizer.json",
        "tokenizer_config.json",
        "special_tokens_map.json",
        "added_tokens.json",
        "vocab.json",
        "merges.txt",
        "tiktoken.model",
        "tokenizer.model",
        "encoding_qwen4.py",
        "tokenization_qwen4.py",
        "chat_template.jinja",
        "generation_config.json",
        "preprocessor_config.json",
        "video_preprocessor_config.json",
    ]
    seen: set[str] = set()
    for fname in aux_files:
        src = adapter_dir / fname if (adapter_dir / fname).exists() else base_snapshot_dir / fname
        if src.exists():
            shutil.copy2(src, out_dir / fname)
            seen.add(fname)
    for src_dir in (base_snapshot_dir, adapter_dir):
        if not src_dir.exists():
            continue
        for item in src_dir.iterdir():
            if not item.is_file():
                continue
            if item.suffix in {".model", ".tiktoken", ".jinja", ".py"} and item.name not in seen:
                shutil.copy2(item, out_dir / item.name)
                seen.add(item.name)


def merge_lora_into_bf16_shards(
    base_snapshot_dir: pathlib.Path,
    adapter_dir: pathlib.Path,
    out_dir: pathlib.Path,
    drop_visual: bool = False,
) -> dict[str, Any]:
    """
    Streams every safetensors shard from `base_snapshot_dir`, dequantizes block-FP8 weights to BF16,
    merges all PEFT LoRA deltas in FP32 -> target dtype, and writes a clean Hugging Face BF16 checkpoint
    in `out_dir` ready for `llama.cpp/convert_hf_to_gguf.py`.
    """
    import torch
    from safetensors.torch import load_file, save_file

    out_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = base_snapshot_dir / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    qcfg = cfg.get("quantization_config") or {}
    raw_bs = qcfg.get("weight_block_size") or [128, 128]
    block_size = (int(raw_bs[0]), int(raw_bs[1]))

    lora_pairs, scaling = collect_lora_pairs(adapter_dir)
    log(f"Loaded {len(lora_pairs)} PEFT LoRA target pairs (scaling={scaling:.4f}) from {adapter_dir}")

    # Copy tokenizer and auxiliary config files (prefer adapter_dir tokenizer if present)
    copy_tokenizer_and_aux_files(base_snapshot_dir, adapter_dir, out_dir)

    # Clean config.json: drop quantization_config so llama.cpp reads standard BF16 tensors
    clean_cfg = dict(cfg)
    had_fp8_quant = "quantization_config" in clean_cfg
    clean_cfg.pop("quantization_config", None)
    if isinstance(clean_cfg.get("text_config"), dict):
        clean_cfg["text_config"] = dict(clean_cfg["text_config"])
        clean_cfg["text_config"].pop("quantization_config", None)
        clean_cfg["text_config"]["dtype"] = "bfloat16"
    (out_dir / "config.json").write_text(json.dumps(clean_cfg, indent=2) + "\n", encoding="utf-8")

    # Discover safetensors shards
    index_path = base_snapshot_dir / "model.safetensors.index.json"
    if index_path.exists():
        index_data = json.loads(index_path.read_text(encoding="utf-8"))
        weight_map: dict[str, str] = index_data["weight_map"]
        shard_names = sorted(set(weight_map.values()))
        # Build map of scale_inv tensors across shards (usually co-located in the same shard)
        scale_shard_map = {k: v for k, v in weight_map.items() if k.endswith("_scale_inv")}
    else:
        single_path = base_snapshot_dir / "model.safetensors"
        if not single_path.exists():
            raise FileNotFoundError(f"No model.safetensors(.index.json) in {base_snapshot_dir}")
        shard_names = ["model.safetensors"]
        scale_shard_map = {}

    merged_lora_keys: set[str] = set()
    dequantized_count = 0
    new_weight_map: dict[str, str] = {}
    total_size_bytes = 0

    for idx, shard_name in enumerate(shard_names, start=1):
        shard_path = base_snapshot_dir / shard_name
        tensors = load_file(str(shard_path), device="cpu")
        shard_key_set = set(tensors.keys())

        # Resolve which LoRA keys target tensors in this shard
        shard_lora_hits: dict[str, str] = {}
        for lora_key in lora_pairs:
            if lora_key in merged_lora_keys:
                continue
            matched = _find_matching_base_key(lora_key, shard_key_set)
            if matched is not None:
                shard_lora_hits[matched] = lora_key

        # Fast zero-copy path: if shard has no FP8 scales, no LoRA hits, and no visual tensors to drop,
        # hardlink/symlink directly instead of duplicating ~41 GiB of untouched PLE N-gram shards on disk.
        has_fp8_in_shard = any(
            k.endswith("_scale_inv") or f"{k}_scale_inv" in scale_shard_map for k in shard_key_set
        )
        has_visual_to_drop = drop_visual and any(
            k.startswith("model.visual.") or k.startswith("visual.") for k in shard_key_set
        )
        if not has_fp8_in_shard and not shard_lora_hits and not has_visual_to_drop and shard_key_set:
            dst_shard = out_dir / shard_name
            if dst_shard.exists() or dst_shard.is_symlink():
                dst_shard.unlink()
            dst_shard.symlink_to(shard_path.resolve())
            for k, tensor in tensors.items():
                new_weight_map[k] = shard_name
                total_size_bytes += tensor.numel() * tensor.element_size()
            del tensors
            gc.collect()
            log(f"Linked untouched BF16 shard {idx}/{len(shard_names)} ({shard_name}, zero-copy symlink)")
            continue

        out_tensors: dict[str, Any] = {}
        for k, tensor in tensors.items():
            if k.endswith("_scale_inv"):
                continue
            if drop_visual and (k.startswith("model.visual.") or k.startswith("visual.")):
                continue

            scale_key = f"{k}_scale_inv"
            if scale_key in tensors:
                tensor = dequantize_block_fp8(tensor, tensors[scale_key], block_size=block_size)
                dequantized_count += 1
            elif scale_key in scale_shard_map:
                other_shard = load_file(str(base_snapshot_dir / scale_shard_map[scale_key]), device="cpu")
                tensor = dequantize_block_fp8(tensor, other_shard[scale_key], block_size=block_size)
                del other_shard
                dequantized_count += 1

            if k in shard_lora_hits:
                lora_key = shard_lora_hits[k]
                lora_a, lora_b = lora_pairs[lora_key]
                delta = (lora_b.to(torch.float32) @ lora_a.to(torch.float32)) * scaling
                if tuple(delta.shape) != tuple(tensor.shape):
                    raise ValueError(
                        f"LoRA shape mismatch for {k}: base={tuple(tensor.shape)}, delta={tuple(delta.shape)}"
                    )
                tensor = (tensor.to(torch.float32) + delta).to(tensor.dtype)
                merged_lora_keys.add(lora_key)

            out_tensors[k] = tensor.contiguous()
            new_weight_map[k] = shard_name
            total_size_bytes += tensor.numel() * tensor.element_size()

        if out_tensors:
            save_file(out_tensors, str(out_dir / shard_name))
        del tensors, out_tensors
        gc.collect()
        if idx % 5 == 0 or idx == len(shard_names):
            log(
                f"Merged shard {idx}/{len(shard_names)} ({shard_name}) | "
                f"fp8_dequant={dequantized_count} | lora_merged={len(merged_lora_keys)}/{len(lora_pairs)}"
            )

    unmatched = sorted(set(lora_pairs.keys()) - merged_lora_keys)
    if unmatched:
        raise RuntimeError(
            f"Refusing to export partial merge: {len(unmatched)}/{len(lora_pairs)} LoRA pairs "
            f"were not matched in base model shards: {unmatched[:6]}"
        )

    if len(shard_names) > 1 or index_path.exists():
        new_index = {
            "metadata": {"total_size": total_size_bytes},
            "weight_map": new_weight_map,
        }
        (out_dir / "model.safetensors.index.json").write_text(
            json.dumps(new_index, indent=2) + "\n", encoding="utf-8"
        )

    summary = {
        "had_fp8_quant": had_fp8_quant,
        "shards_processed": len(shard_names),
        "fp8_tensors_dequantized": dequantized_count,
        "lora_pairs_merged": len(merged_lora_keys),
        "total_size_gib": round(total_size_bytes / (1024**3), 2),
    }
    log(f"BF16 merge verified: {json.dumps(summary)}")
    return summary


def ensure_llama_cpp(llama_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    """Ensures mainline llama.cpp (>= PR #33626 qwen4exp + --no-ple / --ple-only) and llama-quantize are built."""
    converter = llama_dir / "convert_hf_to_gguf.py"
    if not converter.exists():
        run_cmd(["git", "clone", "--depth", "1", "https://github.com/ggml-org/llama.cpp.git", str(llama_dir)])
    else:
        try:
            run_cmd(["git", "pull", "--ff-only"], cwd=llama_dir)
        except subprocess.CalledProcessError:
            log("Warning: git pull on existing llama.cpp skipped; verifying local converter capabilities.")

    conv_src = converter.read_text(encoding="utf-8", errors="ignore")
    if "--no-ple" not in conv_src or "--ple-only" not in conv_src:
        raise RuntimeError(
            f"{converter} does not support `--no-ple`/`--ple-only` (requires llama.cpp >= b12969 / PR #33626)."
        )

    quant_bin = llama_dir / "build" / "bin" / "llama-quantize"
    if not quant_bin.exists():
        run_cmd(
            [
                "cmake",
                "-B",
                "build",
                "-DGGML_CUDA=OFF",
                "-DLLAMA_BUILD_TESTS=OFF",
                "-DLLAMA_BUILD_EXAMPLES=OFF",
            ],
            cwd=llama_dir,
        )
        nproc = str(max(2, os.cpu_count() or 4))
        run_cmd(["cmake", "--build", "build", "--target", "llama-quantize", "-j", nproc], cwd=llama_dir)

    if not quant_bin.exists():
        raise FileNotFoundError(f"llama-quantize binary not found after build at {quant_bin}")
    return converter, quant_bin


def build_usage_markdown(
    model_prefix: str,
    quants: list[str],
    ple_filename: str | None,
    hf_repo: str | None,
    merge_summary: dict[str, Any],
) -> str:
    primary_quant = quants[0] if quants else "Q4_K_M"
    backbone_file = f"{model_prefix}-{primary_quant}.gguf"
    ple_flag = f"  --ple {ple_filename} \\\n" if ple_filename else ""
    ple_note = (
        f"- **PLE N-gram sidecar**: `{ple_filename}` (zero-VRAM NVMe mmap streaming via `--load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU`)\n"
        if ple_filename
        else ""
    )
    return (
        f"# {model_prefix} — Split GGUF Deployment Guide (`llama.cpp >= b12969`)\n\n"
        f"- **Source HF repo**: `{hf_repo or 'local'}`\n"
        f"- **Exported backbone quantizations**: {', '.join(f'`{model_prefix}-{q}.gguf`' for q in quants)}\n"
        f"{ple_note}"
        f"- **Merge summary**: `{json.dumps(merge_summary)}`\n\n"
        f"## Recommended `llama-server` Invocation\n\n"
        f"```bash\n"
        f"llama-server \\\n"
        f"  -m {backbone_file} \\\n"
        f"{ple_flag}"
        f"  --load-mode mmap \\\n"
        f"  --lazy-mode on \\\n"
        f"  -ot per_layer_token_embd=CPU \\\n"
        f"  -c 32768 \\\n"
        f"  --host 127.0.0.1 --port 8080\n"
        f"```\n"
    )


def run_self_test() -> None:
    """Offline unit test for block-FP8 dequantization + streaming PEFT LoRA merge."""
    import torch
    from safetensors.torch import load_file, save_file

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        base_dir = root / "base_fp8"
        adapter_dir = root / "adapter"
        out_dir = root / "merged_bf16"
        base_dir.mkdir()
        adapter_dir.mkdir()

        # Synthetic 256x256 BF16 attention projection + 2x128x128 FP8 MoE expert with block scale_inv
        torch.manual_seed(42)
        q_w = torch.randn(256, 256, dtype=torch.bfloat16)
        moe_fp8 = torch.randn(2, 128, 128, dtype=torch.float32).to(torch.float8_e4m3fn)
        moe_scale = torch.tensor([[[0.5]], [[0.25]]], dtype=torch.float32)

        save_file(
            {
                "model.language_model.layers.0.self_attn.q_proj.weight": q_w,
                "model.language_model.layers.0.mlp.experts.gate_up_proj": moe_fp8,
                "model.language_model.layers.0.mlp.experts.gate_up_proj_scale_inv": moe_scale,
            },
            str(base_dir / "model.safetensors"),
        )
        (base_dir / "config.json").write_text(
            json.dumps(
                {
                    "model_type": "qwen4_moe",
                    "quantization_config": {"quant_method": "fp8", "weight_block_size": [128, 128]},
                    "text_config": {"dtype": "bfloat16"},
                }
            ),
            encoding="utf-8",
        )

        # Synthetic rank-4 LoRA on q_proj (alpha=8 -> scaling=2.0)
        lora_a = torch.full((4, 256), 0.1, dtype=torch.bfloat16)
        lora_b = torch.full((256, 4), 0.2, dtype=torch.bfloat16)
        save_file(
            {
                "base_model.model.model.language_model.layers.0.self_attn.q_proj.lora_A.weight": lora_a,
                "base_model.model.model.language_model.layers.0.self_attn.q_proj.lora_B.weight": lora_b,
            },
            str(adapter_dir / "adapter_model.safetensors"),
        )
        (adapter_dir / "adapter_config.json").write_text(
            json.dumps({"r": 4, "lora_alpha": 8, "use_rslora": False}),
            encoding="utf-8",
        )

        summary = merge_lora_into_bf16_shards(base_dir, adapter_dir, out_dir)
        assert summary["fp8_tensors_dequantized"] == 1, summary
        assert summary["lora_pairs_merged"] == 1, summary

        merged = load_file(str(out_dir / "model.safetensors"), device="cpu")
        assert "model.language_model.layers.0.mlp.experts.gate_up_proj_scale_inv" not in merged
        assert merged["model.language_model.layers.0.mlp.experts.gate_up_proj"].dtype == torch.bfloat16
        expected_q = (q_w.float() + (lora_b.float() @ lora_a.float()) * 2.0).to(torch.bfloat16)
        assert torch.allclose(
            merged["model.language_model.layers.0.self_attn.q_proj.weight"], expected_q, atol=1e-2
        )
        merged_cfg = json.loads((out_dir / "config.json").read_text(encoding="utf-8"))
        assert "quantization_config" not in merged_cfg

    print("EXPORT_QWEN4_35B_GGUF_SELF_TEST_PASSED", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Merge Qwen4-35B-A3B LoRA (FP8 or BF16 base) and export split Backbone + PLE GGUFs."
    )
    parser.add_argument("--self-test", action="store_true", help="Run offline merge & FP8-dequant self-test.")
    parser.add_argument(
        "--base-model",
        type=str,
        default="Qwen/Qwen4-35B-A3B-FP8",
        help="Base HF repo ID or local directory (`Qwen/Qwen4-35B-A3B-FP8` reuses local Colab cache).",
    )
    parser.add_argument(
        "--adapter-dir",
        type=pathlib.Path,
        default=pathlib.Path("/content/clinarc-35b/run_v2/final_adapter"),
        help="Local directory containing `adapter_model.safetensors` & `adapter_config.json` (or downloaded from --adapter-hf-repo).",
    )
    parser.add_argument(
        "--adapter-hf-repo",
        type=str,
        default=None,
        help="Optional HF repo to download adapter from if --adapter-dir does not exist locally.",
    )
    parser.add_argument(
        "--adapter-hf-subfolder",
        type=str,
        default="",
        help="Optional subfolder inside --adapter-hf-repo (e.g. `checkpoints/v2-cleared/sft_v9-latest`).",
    )
    parser.add_argument(
        "--work-dir",
        type=pathlib.Path,
        default=pathlib.Path("/content/clinarc-35b/gguf_export"),
    )
    parser.add_argument(
        "--llama-cpp-dir",
        type=pathlib.Path,
        default=pathlib.Path("/content/llama.cpp"),
    )
    parser.add_argument(
        "--model-prefix",
        type=str,
        default="clinarc-slm-35b-a3b-v2",
        help="Output GGUF filename prefix.",
    )
    parser.add_argument(
        "--quants",
        type=str,
        default="Q4_K_M",
        help="Comma-separated llama-quantize targets for backbone GGUF (e.g. `Q4_K_M` or `Q4_K_M,Q8_0`).",
    )
    parser.add_argument(
        "--ple-outtype",
        type=str,
        default="q8_0",
        help="Precision for standalone `--ple-only` n-gram table (`q8_0`, `bf16`, or `skip`).",
    )
    parser.add_argument(
        "--keep-merged-bf16",
        action="store_true",
        help="Retain temporary merged BF16 Hugging Face directory after GGUF export.",
    )
    parser.add_argument(
        "--reuse-merged-bf16",
        action="store_true",
        help="Reuse existing merged_bf16 directory if model.safetensors.index.json already exists.",
    )
    parser.add_argument(
        "--hf-repo",
        type=str,
        default="PandacatAI/clinarc-slm-35b-a3b-v2",
        help="Target Hugging Face repo for uploading GGUF files.",
    )
    parser.add_argument(
        "--hf-subdir",
        type=str,
        default="gguf",
        help="Subdirectory inside --hf-repo where GGUF artifacts will be uploaded.",
    )
    parser.add_argument("--skip-upload", action="store_true", help="Export locally without pushing to Hugging Face.")
    args = parser.parse_args()

    if args.self_test:
        run_self_test()
        return

    from huggingface_hub import HfApi, snapshot_download

    hf_token = os.environ.get("HF_TOKEN", "").strip() or None
    args.work_dir.mkdir(parents=True, exist_ok=True)

    # 1. Resolve base model directory (reuses local HF cache when base_model is a repo ID)
    if pathlib.Path(args.base_model).exists():
        base_dir = pathlib.Path(args.base_model)
    else:
        log(f"Resolving base model snapshot `{args.base_model}` from HF cache...")
        base_dir = pathlib.Path(snapshot_download(repo_id=args.base_model, token=hf_token))

    # 2. Resolve adapter directory
    adapter_dir = args.adapter_dir
    if not (adapter_dir / "adapter_model.safetensors").exists():
        if not args.adapter_hf_repo:
            raise FileNotFoundError(
                f"Adapter not found at {adapter_dir} and no --adapter-hf-repo specified."
            )
        dl_dir = args.work_dir / "downloaded_adapter"
        allow = [f"{args.adapter_hf_subfolder.rstrip('/')}/*"] if args.adapter_hf_subfolder else None
        snapshot_download(
            repo_id=args.adapter_hf_repo,
            local_dir=str(dl_dir),
            allow_patterns=allow,
            token=hf_token,
        )
        adapter_dir = dl_dir / args.adapter_hf_subfolder if args.adapter_hf_subfolder else dl_dir

    # 3. Stream-merge base + LoRA into clean BF16 safetensors (or reuse completed merge)
    merged_dir = args.work_dir / "merged_bf16"
    if args.reuse_merged_bf16 and (merged_dir / "model.safetensors.index.json").exists() and (merged_dir / "config.json").exists():
        log(f"Reusing completed merged BF16 checkpoint at {merged_dir}; refreshing tokenizer & aux files...")
        copy_tokenizer_and_aux_files(base_dir, adapter_dir, merged_dir)
        merge_summary = {"reused_merged_bf16": True}
    else:
        merge_summary = merge_lora_into_bf16_shards(base_dir, adapter_dir, merged_dir)

    # 4. Ensure mainline llama.cpp + tiktoken/sentencepiece and convert split Backbone + PLE GGUFs
    try:
        import tiktoken  # noqa: F401
    except ImportError:
        run_cmd([sys.executable, "-m", "pip", "-q", "install", "-U", "tiktoken", "sentencepiece", "gguf", "protobuf"])
    converter, quant_bin = ensure_llama_cpp(args.llama_cpp_dir)
    gguf_out_dir = args.work_dir / "artifacts"
    gguf_out_dir.mkdir(parents=True, exist_ok=True)

    backbone_bf16 = args.work_dir / f"{args.model_prefix}-backbone-BF16.gguf"
    run_cmd(
        [
            sys.executable,
            str(converter),
            str(merged_dir),
            "--no-ple",
            "--outtype",
            "bf16",
            "--outfile",
            str(backbone_bf16),
        ]
    )

    # Preserve cleaned config.json (without FP8 quantization_config) for PLE-only view,
    # then immediately reclaim ~70 GiB of merged BF16 backbone shards before llama-quantize.
    clean_config_bytes = (merged_dir / "config.json").read_bytes() if (merged_dir / "config.json").exists() else None
    if not args.keep_merged_bf16 and merged_dir.exists():
        log(f"Reclaiming temporary merged BF16 directory before quantization: {merged_dir}")
        shutil.rmtree(merged_dir, ignore_errors=True)

    quants = [q.strip().upper() for q in args.quants.split(",") if q.strip()]
    exported_files: list[pathlib.Path] = []
    for q in quants:
        if q == "BF16":
            dest = gguf_out_dir / f"{args.model_prefix}-BF16.gguf"
            shutil.move(str(backbone_bf16), str(dest))
            exported_files.append(dest)
        else:
            dest = gguf_out_dir / f"{args.model_prefix}-{q}.gguf"
            run_cmd([str(quant_bin), str(backbone_bf16), str(dest), q])
            exported_files.append(dest)

    if backbone_bf16.exists():
        backbone_bf16.unlink()

    ple_filename: str | None = None
    if args.ple_outtype.lower() != "skip":
        ple_tag = args.ple_outtype.upper()
        ple_filename = f"{args.model_prefix}-ple-{ple_tag}.gguf"
        ple_dest = gguf_out_dir / ple_filename
        # Build zero-copy symlink view over frozen base_dir with cleaned config.json for --ple-only export
        ple_src_dir = merged_dir if merged_dir.exists() else (args.work_dir / "ple_view")
        if not merged_dir.exists():
            if ple_src_dir.exists():
                shutil.rmtree(ple_src_dir, ignore_errors=True)
            ple_src_dir.mkdir(parents=True, exist_ok=True)
            for item in base_dir.iterdir():
                dst = ple_src_dir / item.name
                if item.name == "config.json" and clean_config_bytes is not None:
                    dst.write_bytes(clean_config_bytes)
                else:
                    dst.symlink_to(item.resolve())
        run_cmd(
            [
                sys.executable,
                str(converter),
                str(ple_src_dir),
                "--ple-only",
                "--outtype",
                args.ple_outtype.lower(),
                "--outfile",
                str(ple_dest),
            ]
        )
        exported_files.append(ple_dest)
        if ple_src_dir != merged_dir and ple_src_dir.exists():
            shutil.rmtree(ple_src_dir, ignore_errors=True)

    usage_md = gguf_out_dir / "GGUF_USAGE.md"
    usage_md.write_text(
        build_usage_markdown(args.model_prefix, quants, ple_filename, args.hf_repo, merge_summary),
        encoding="utf-8",
    )
    exported_files.append(usage_md)

    if not args.keep_merged_bf16 and merged_dir.exists():
        shutil.rmtree(merged_dir, ignore_errors=True)

    for f in exported_files:
        size_gb = f.stat().st_size / (1024**3)
        log(f"Exported artifact: {f.name} ({size_gb:.2f} GiB)")

    # 5. Upload to Hugging Face
    if not args.skip_upload:
        if not hf_token:
            raise RuntimeError("HF_TOKEN required to upload GGUFs (or pass --skip-upload).")
        api = HfApi(token=hf_token)
        api.create_repo(repo_id=args.hf_repo, repo_type="model", private=True, exist_ok=True)
        subdir = args.hf_subdir.strip("/")
        for f in exported_files:
            remote_path = f"{subdir}/{f.name}" if subdir else f.name
            log(f"Uploading {f.name} -> {args.hf_repo}/{remote_path} ...")
            api.upload_file(
                path_or_fileobj=str(f),
                path_in_repo=remote_path,
                repo_id=args.hf_repo,
                repo_type="model",
                commit_message=f"Upload {f.name} (Qwen4-35B-A3B split GGUF)",
            )
        log(f"CLINARC_35B_GGUF_EXPORT_COMPLETE -> {args.hf_repo}/{subdir}")
    else:
        log(f"CLINARC_35B_GGUF_EXPORT_COMPLETE (local only) -> {gguf_out_dir}")


if __name__ == "__main__":
    main()
