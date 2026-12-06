#!/usr/bin/env python3
"""
Attaches to the already-running Track A (604k CT.gov) & Track D (30k ISRCTN) fetchers on `clinarc-full-ingest`,
completes Track C (Full Batched PMC OA CC0/CC-BY Study Protocols with XML esearch to avoid NCBI JSON control-char bugs),
archives full raw snapshot to Cloudflare R2 EU, builds full stratified 8-rule SFT, and pushes `PandacatAI/clinarc-training-full`.
"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

WORK = pathlib.Path("/content/clinarc-full")
CORPUS = WORK / "corpus"
ENV_FILE = WORK / ".dev.vars"


def run(cmd: list[str]) -> None:
    print(f"\n$ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True)


def load_env() -> None:
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ[k.strip()] = v.strip()
    os.environ["AWS_DEFAULT_REGION"] = "auto"
    os.environ["AWS_REQUEST_CHECKSUM_CALCULATION"] = "when_required"
    os.environ["AWS_RESPONSE_CHECKSUM_VALIDATION"] = "when_required"


def evaluate_pmc_commercial_license(xml_block: str) -> tuple[bool, str, str | None]:
    m = re.search(r"<license\b[\s\S]*?</license>", xml_block, re.IGNORECASE)
    if not m:
        return False, "MISSING", None
    block = m.group(0)
    uri_m = re.search(r'xlink:href="([^"]+)"', block, re.IGNORECASE)
    uri = uri_m.group(1) if uri_m else None
    norm = f"{block} {uri or ''}".lower()
    if re.search(r"\bby-nc\b|\bnc-sa\b|\bnc-nd\b|\bby-nd\b|non-?commercial|no-?derivatives", norm):
        return False, "NON_COMMERCIAL_OR_ND", uri
    if re.search(r"publicdomain/zero/1\.0|\bcc0\b|creative commons zero", norm):
        return True, "CC0-1.0", uri
    if re.search(r"licenses/by/(4\.0|3\.0|2\.0)|\bcc[\s-]?by\b|creative commons attribution\b", norm):
        return True, "CC-BY", uri
    return False, "UNVERIFIED_OTHER", uri


def fetch_url_text(url: str, retries: int = 4) -> str:
    for attempt in range(1, retries + 2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ClinArc-Full-Ingest/1.1"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception:
            if attempt > retries:
                raise
            time.sleep(1.2 * (2 ** (attempt - 1)))
    return ""


def ingest_full_pmc_oa_batched() -> dict:
    track_dir = CORPUS / "track-c-pmc-oa-cleared"
    xml_dir = track_dir / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    api_key = os.environ.get("NCBI_API_KEY", "").strip()
    eutils = "https" + "://eutils.ncbi.nlm.nih.gov/entrez/eutils"
    query = '"study protocol"[Title] AND "open access"[filter]'

    # Use retmode=xml for esearch so NCBI never emits unescaped control characters in JSON!
    all_ids: list[str] = []
    retstart = 0
    total_count = 0
    while True:
        params = {"db": "pmc", "term": query, "retmode": "xml", "retstart": str(retstart), "retmax": "5000"}
        if api_key:
            params["api_key"] = api_key
        xml_resp = fetch_url_text(f"{eutils}/esearch.fcgi?{urllib.parse.urlencode(params)}")
        if total_count == 0:
            cm = re.search(r"<Count>(\d+)</Count>", xml_resp)
            total_count = int(cm.group(1)) if cm else 0
        ids = re.findall(r"<Id>(\d+)</Id>", xml_resp)
        if not ids:
            break
        all_ids.extend(ids)
        retstart += len(ids)
        print(f"[Track C PMC Full] Discovered {len(all_ids)} / {total_count} Open Access Study Protocol IDs", flush=True)
        if retstart >= total_count:
            break
        time.sleep(0.15)

    batches = [all_ids[i : i + 40] for i in range(0, len(all_ids), 40)]
    cleared = rejected = inspected = 0
    ledger_f = (track_dir / "attribution-ledger.jsonl").open("w", encoding="utf-8")
    index_f = (track_dir / "pmc-protocols-cleared.jsonl").open("w", encoding="utf-8")

    def fetch_batch(batch_ids: list[str]) -> list[str]:
        p = {"db": "pmc", "id": ",".join(batch_ids), "retmode": "xml"}
        if api_key:
            p["api_key"] = api_key
        xml_feed = fetch_url_text(f"{eutils}/efetch.fcgi?{urllib.parse.urlencode(p)}")
        return re.findall(r"<article\b[\s\S]*?</article>", xml_feed, re.IGNORECASE)

    with ThreadPoolExecutor(max_workers=4 if api_key else 2) as pool:
        for b_idx in range(0, len(batches), 8):
            window = batches[b_idx : b_idx + 8]
            futs = [pool.submit(fetch_batch, b) for b in window]
            for fut in as_completed(futs):
                try:
                    articles = fut.result()
                except Exception as exc:
                    print(f"[Track C PMC Warn] Batch failed: {exc}", flush=True)
                    continue
                for art_xml in articles:
                    inspected += 1
                    pmc_m = re.search(r'<article-id[^>]*pub-id-type="pmc"[^>]*>\s*(?:PMC)?(\d+)\s*</article-id>', art_xml, re.IGNORECASE)
                    pmc_id = f"PMC{pmc_m.group(1)}" if pmc_m else f"PMC_UNK_{inspected}"
                    ok, lic_code, lic_uri = evaluate_pmc_commercial_license(art_xml)
                    if not ok:
                        rejected += 1
                        continue
                    title_m = re.search(r"<article-title[^>]*>([\s\S]*?)</article-title>", art_xml, re.IGNORECASE)
                    title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", title_m.group(1))).strip() if title_m else pmc_id
                    ncts = sorted({m.upper() for m in re.findall(r"\bNCT\d{8}\b", art_xml, re.IGNORECASE)})
                    sha = hashlib.sha256(art_xml.encode("utf-8")).hexdigest()
                    (xml_dir / f"{pmc_id}.xml").write_text(art_xml, encoding="utf-8")
                    entry = {
                        "pmcId": pmc_id,
                        "title": title,
                        "licenseCode": lic_code,
                        "licenseUri": lic_uri,
                        "canTrain": "PERMITTED",
                        "linkedNctIds": ncts,
                        "sha256": sha,
                        "xmlBytes": len(art_xml.encode("utf-8")),
                    }
                    ledger_f.write(json.dumps(entry, ensure_ascii=False) + "\n")
                    index_f.write(json.dumps({**entry, "xmlPath": f"xml/{pmc_id}.xml"}, ensure_ascii=False) + "\n")
                    cleared += 1
            ledger_f.flush()
            index_f.flush()
            if (b_idx // 8) % 5 == 0:
                print(f"[Track C PMC Full] batches={min(len(batches), b_idx+8)}/{len(batches)} | inspected={inspected}, cleared(CC0/CC-BY)={cleared}, rejected={rejected}", flush=True)
            time.sleep(0.35)

    ledger_f.close()
    index_f.close()
    return {"inspected": inspected, "cleared": cleared, "rejected": rejected}


def ensure_node_tracks_complete() -> None:
    """Monitors the already-running Track A (ctgov) & Track D (isrctn) Node processes (re-resuming from checkpoint if needed)."""
    while True:
        procs = subprocess.getoutput("ps aux | grep 'clinarc-fetch-training-corpus.mjs' | grep -v grep")
        a_tail = subprocess.getoutput(f"tail -n 1 {WORK}/track_a_ctgov.log")
        d_tail = subprocess.getoutput(f"tail -n 1 {WORK}/track_d_isrctn.log")
        print(f"  [Stream Monitor] A: {a_tail} || D: {d_tail}", flush=True)
        if not procs.strip():
            break
        time.sleep(30)

    # Verify both checkpoint.json files report completed=True; if either interrupted mid-flight, resume cleanly!
    a_ckpt_p = CORPUS / "track-a-ctgov-json" / "checkpoint.json"
    if not (a_ckpt_p.exists() and json.loads(a_ckpt_p.read_text()).get("completed")):
        print("[Track A] Resuming CT.gov full pull to completion...", flush=True)
        run(["node", str(WORK / "clinarc-fetch-training-corpus.mjs"), "--out", str(CORPUS), "--track", "ctgov", "--page-size", "1000", "--max-studies", "0", "--delay-ms", "60"])

    d_ckpt_p = CORPUS / "track-d-isrctn-cleared" / "isrctn-checkpoint.json"
    if not (d_ckpt_p.exists() and json.loads(d_ckpt_p.read_text()).get("completed")):
        print("[Track D] Resuming UK ISRCTN full pull to completion...", flush=True)
        run(["node", str(WORK / "clinarc-fetch-training-corpus.mjs"), "--out", str(CORPUS), "--track", "isrctn", "--max-isrctn", "0", "--delay-ms", "60"])


def main() -> None:
    load_env()
    try:
        pmc_summary = ingest_full_pmc_oa_batched()
        print("[Track C PMC Full Done]", pmc_summary, flush=True)

        ensure_node_tracks_complete()
        print("[All 3 Full Registries Completed!] Compressing & archiving to Cloudflare R2 EU...", flush=True)

        acct = os.environ["R2_ACCOUNT_ID"]
        bucket = os.environ["R2_BUCKET"]
        endpoint = "https" + "://" + acct + ".eu.r2.cloudflarestorage.com"
        archive_path = WORK / "raw-full-600k-pmc-isrctn.tar.zst"
        run([
            "tar", "--use-compress-program=zstd -T0 -6",
            "-cf", str(archive_path),
            "-C", str(CORPUS),
            "track-a-ctgov-json", "track-c-pmc-oa-cleared", "track-d-isrctn-cleared",
        ])
        run([
            "aws", "s3", "cp", str(archive_path),
            f"s3://{bucket}/raw-snapshots/raw-full-600k-pmc-isrctn.tar.zst",
            "--endpoint-url", endpoint,
        ])
        print("[R2 Full Snapshot Uploaded!]", flush=True)

        # Build Full-Scale v6 Stratified 8-Rule SFT Dataset & Push to Hugging Face Private
        sft_dir = WORK / "sft_full"
        parquet_dir = WORK / "parquet_full"
        run([
            sys.executable, str(WORK / "03_build_sft_fact_ir.py"),
            "--corpus", str(CORPUS), "--out", str(sft_dir), "--max-per-rule", "15000",
        ])
        run([
            sys.executable, str(WORK / "04_pack_parquet_and_push_hf.py"),
            "--in-dir", str(sft_dir), "--out-dir", str(parquet_dir),
            "--push", "--repo-id", "PandacatAI/clinarc-training-full",
        ])
        print("[HF Full Dataset Uploaded] -> PandacatAI/clinarc-training-full", flush=True)
    finally:
        if ENV_FILE.exists():
            ENV_FILE.unlink()
    print("\nCLINARC_FULL_INGEST_ALL_DONE", flush=True)


if __name__ == "__main__":
    main()
