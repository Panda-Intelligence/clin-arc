/**
 * ProtocolLens Studio - Scroll-Locked Animated Bézier Connectors,
 * Smooth Upward Scroll, Guided 3-Step UX, A2UI v0.8 & Thinking Chat
 */

(() => {
  const REDLINE_RULES = {
    "find-p1-hepatic": { target: "transaminases > 3.0 x ULN", replacement: "transaminases (AST/ALT) > 2.5 x ULN" },
    "find-p1-renal-unit": { target: "serum creatinine > 180 umol/L", replacement: "serum creatinine > 132.6 umol/L (1.5 mg/dL)" },
    "find-p2-safety-kb": { target: "QTcF prolongation > 480 ms", replacement: "QTcF prolongation > 480 ms (hold) or >= 501 ms (CTCAE v6 Grade 3, permanent discontinuation)" },
    "find-p4-vision-soa": { target: "QTcF > 470 ms", replacement: "QTcF > 450 ms (aligned with Section 4.1)" },
    "find-p5-e6r3-omop": { target: "Hepatotoxicity manifesting as asymptomatic transaminitis, electrophysiologic ventricular repolarization prolongation", replacement: "Blood tests may show liver stress you do not feel, and the medicine may change your heart rhythm" }
  };

  const state = {
    phase: "idle",
    documents: null,
    uploadedPdfUrl: null,
    uploadedPdfName: null,
    activeDoc: "protocol",
    leftViewMode: "annotated",
    activeRightTab: "a2ui",
    annotationsByDoc: { protocol: [], soa: [], icf: [] },
    latestFindings: [],
    acceptedFindings: new Set(),
    reviewedFindings: new Set(),
    auditEvents: [],
    latestHash: '00000000000000',
    engineLabel: '离线 4B 确定性演示引擎',
    soaBoxesVisible: false,
    wireCount: 0,
    live4bOnline: false,
    scrollAnimId: null,
    focusedFindingId: null,
    drawnConnectors: new Set(),
    connectorRaf: null
  };

  const els = {
    workspace: document.getElementById("workspace"),
    connectorOverlay: document.getElementById("connectorOverlay"),
    modelStatusPill: document.getElementById("modelStatusPill"),
    llamaStatusDot: document.getElementById("llamaStatusDot"),
    modelStatusText: document.getElementById("modelStatusText"),
    chatEngineTag: document.getElementById("chatEngineTag"),
    engineMode: document.getElementById("engineMode"),
    animSpeed: document.getElementById("animSpeed"),
    startReviewBtn: document.getElementById("startReviewBtn"),
    resetBtn: document.getElementById("resetBtn"),

    step1Badge: document.getElementById("step1Badge"),
    step2Badge: document.getElementById("step2Badge"),
    step3Badge: document.getElementById("step3Badge"),

    pdfFileInput: document.getElementById("pdfFileInput"),
    pdfFileInputHero: document.getElementById("pdfFileInputHero"),
    loadSampleBtn: document.getElementById("loadSampleBtn"),
    loadSampleHeroBtn: document.getElementById("loadSampleHeroBtn"),
    dropzone: document.getElementById("dropzone"),
    uploadStage: document.getElementById("uploadStage"),

    docTabs: document.getElementById("docTabs"),
    viewModeSwitch: document.getElementById("viewModeSwitch"),
    modePdfBtn: document.getElementById("modePdfBtn"),
    modeAnnotatedBtn: document.getElementById("modeAnnotatedBtn"),
    pdfPreviewWrap: document.getElementById("pdfPreviewWrap"),
    pdfFileNameLabel: document.getElementById("pdfFileNameLabel"),
    pdfFrame: document.getElementById("pdfFrame"),

    documentStage: document.getElementById("documentStage"),
    paperSheet: document.getElementById("paperSheet"),
    paperTitle: document.getElementById("paperTitle"),
    paperSubtitle: document.getElementById("paperSubtitle"),
    paperStateChip: document.getElementById("paperStateChip"),
    docCanvas: document.getElementById("docCanvas"),
    soaVisualCard: document.getElementById("soaVisualCard"),
    soaSvgStage: document.getElementById("soaSvgStage"),
    soaVisionBadge: document.getElementById("soaVisionBadge"),

    scanBanner: document.getElementById("scanBanner"),
    scanSpinner: document.getElementById("scanSpinner"),
    scanDoneIcon: document.getElementById("scanDoneIcon"),
    scanBannerText: document.getElementById("scanBannerText"),
    scanProgressFill: document.getElementById("scanProgressFill"),

    a2uiTabPanel: document.getElementById("a2uiTabPanel"),
    chatTabPanel: document.getElementById("chatTabPanel"),
    a2uiSummaryHost: document.getElementById("a2uiSummaryHost"),
    a2uiFindingsHost: document.getElementById("a2uiFindingsHost"),
    emptyState: document.getElementById("emptyState"),
    rightMeta: document.getElementById("rightMeta"),
    closureBar: document.getElementById("closureBar"),
    closureTitle: document.getElementById("closureTitle"),
    closureSub: document.getElementById("closureSub"),
    auditSealBadge: document.getElementById("auditSealBadge"),
    reverifyBtn: document.getElementById("reverifyBtn"),
    exportReportBtn: document.getElementById("exportReportBtn"),
    exportCleanBtn: document.getElementById("exportCleanBtn"),
    exportUsdmBtn: document.getElementById("exportUsdmBtn"),
    exportSqlBtn: document.getElementById("exportSqlBtn"),
    exportAuditBtn: document.getElementById("exportAuditBtn"),

    chatMessages: document.getElementById("chatMessages"),
    chatForm: document.getElementById("chatForm"),
    chatInput: document.getElementById("chatInput"),
    chatSendBtn: document.getElementById("chatSendBtn"),

    inspectorDrawer: document.getElementById("inspectorDrawer"),
    inspectorBody: document.getElementById("inspectorBody"),
    wireCount: document.getElementById("wireCount"),
    toggleInspectorBtn: document.getElementById("toggleInspectorBtn"),
    closeInspectorBtn: document.getElementById("closeInspectorBtn"),
    clearWireBtn: document.getElementById("clearWireBtn")
  };

  /* -----------------------------------------------------------------------
   * Scroll-Locked Animated SVG Bézier Connectors
   * Recomputes exact viewport coordinates on every scroll/resize/animation frame
   * and clips cleanly to both pane viewports so lines never misalign or overflow.
   * ----------------------------------------------------------------------- */
  const TONE_COLOR = {
    conflict: "#dc2626",
    warning: "#d97706",
    verified: "#059669",
    info: "#2563eb",
    purple: "#7c3aed"
  };

  function scheduleConnectorSync() {
    if (state.connectorRaf) return;
    state.connectorRaf = requestAnimationFrame(() => {
      state.connectorRaf = null;
      syncConnectors();
    });
  }

  function syncConnectors() {
    const svg = els.connectorOverlay;
    if (!svg) return;

    // Only draw connectors when annotated view and A2UI tab are both visible
    if (state.phase === "idle" || state.leftViewMode !== "annotated" || state.activeRightTab !== "a2ui") {
      svg.innerHTML = "";
      return;
    }

    const wsRect = els.workspace.getBoundingClientRect();
    const leftRect = els.documentStage.getBoundingClientRect();
    const rightRect = els.a2uiTabPanel.getBoundingClientRect();

    // Group visible left highlights by findingId (pick the primary/first visible mark per finding)
    const leftMarksByFinding = new Map();
    const marks = els.docCanvas.querySelectorAll(".ann-mark[data-finding]");
    for (const m of marks) {
      const fid = m.dataset.finding;
      if (!fid || leftMarksByFinding.has(fid)) continue;
      const r = m.getBoundingClientRect();
      // Must be vertically inside the left scrollable viewport
      if (r.bottom < leftRect.top + 8 || r.top > leftRect.bottom - 8) continue;
      leftMarksByFinding.set(fid, { el: m, rect: r });
    }

    const ns = "http://www.w3.org/2000/svg";
    const frag = document.createDocumentFragment();
    const cards = els.a2uiFindingsHost.querySelectorAll(".a2ui-card[data-finding-id]");

    for (const card of cards) {
      const fid = card.dataset.findingId;
      const leftEntry = leftMarksByFinding.get(fid);
      if (!leftEntry) continue;

      const cRect = card.getBoundingClientRect();
      // Right anchor point (at the card's left-edge dot: top + 27px)
      const anchorY = cRect.top + 27;
      if (anchorY < rightRect.top + 6 || anchorY > rightRect.bottom - 6) continue;

      const x1 = Math.min(leftEntry.rect.right + 4, leftRect.right - 6) - wsRect.left;
      const y1 = Math.max(leftRect.top + 10, Math.min(leftRect.bottom - 10, leftEntry.rect.top + leftEntry.rect.height / 2)) - wsRect.top;
      const x2 = (cRect.left + 6) - wsRect.left;
      const y2 = anchorY - wsRect.top;

      const dx = Math.max(48, (x2 - x1) * 0.46);
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      let tone = "info";
      if (card.classList.contains("tone-conflict")) tone = "conflict";
      else if (card.classList.contains("tone-warning")) tone = "warning";
      else if (card.classList.contains("tone-verified")) tone = "verified";
      const color = TONE_COLOR[tone] || "#2563eb";

      const isFocused = state.focusedFindingId === fid;
      const hasAnyFocus = Boolean(state.focusedFindingId);
      const opacity = isFocused ? 0.92 : (hasAnyFocus ? 0.14 : 0.34);
      const width = isFocused ? 2.2 : 1.35;

      const isFirstDraw = !state.drawnConnectors.has(fid);
      if (isFirstDraw) state.drawnConnectors.add(fid);

      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", String(width));
      path.setAttribute("opacity", String(opacity));
      path.setAttribute("class", isFirstDraw ? "conn-path animate-draw" : "conn-path");
      if (isFirstDraw) {
        const approxLen = Math.hypot(x2 - x1, y2 - y1) * 1.35;
        path.setAttribute("stroke-dasharray", String(approxLen));
        path.setAttribute("stroke-dashoffset", String(approxLen));
      }
      frag.appendChild(path);

      // Animated flowing pulse along the currently focused link
      if (isFocused) {
        const pulse = document.createElementNS(ns, "path");
        pulse.setAttribute("d", d);
        pulse.setAttribute("stroke", "#ffffff");
        pulse.setAttribute("stroke-width", "1.4");
        pulse.setAttribute("opacity", "0.75");
        pulse.setAttribute("class", "conn-pulse");
        frag.appendChild(pulse);
      }

      // Crisp endpoint anchor dots
      const dot1 = document.createElementNS(ns, "circle");
      dot1.setAttribute("cx", x1.toFixed(1));
      dot1.setAttribute("cy", y1.toFixed(1));
      dot1.setAttribute("r", isFocused ? "3.5" : "2.5");
      dot1.setAttribute("fill", color);
      dot1.setAttribute("opacity", String(isFocused ? 1 : opacity + 0.2));
      frag.appendChild(dot1);
    }

    svg.innerHTML = "";
    svg.appendChild(frag);
  }

  function setFocusedFinding(findingId) {
    state.focusedFindingId = findingId || null;
    els.docCanvas.querySelectorAll(".ann-mark.focused").forEach(m => m.classList.remove("focused"));
    els.a2uiFindingsHost.querySelectorAll(".a2ui-card.is-active").forEach(c => c.classList.remove("is-active"));
    if (findingId) {
      els.docCanvas.querySelectorAll(`.ann-mark[data-finding="${findingId}"]`).forEach(m => m.classList.add("focused"));
      const card = els.a2uiFindingsHost.querySelector(`.a2ui-card[data-finding-id="${findingId}"]`);
      if (card) card.classList.add("is-active");
    }
    scheduleConnectorSync();
  }

  /* -----------------------------------------------------------------------
   * Smooth Upward Document Scroll (Syncs Connectors on Every Frame!)
   * ----------------------------------------------------------------------- */
  function smoothScrollTo(container, targetTop, duration = 640) {
    if (state.scrollAnimId) cancelAnimationFrame(state.scrollAnimId);
    const startTop = container.scrollTop;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const clampedTarget = Math.min(maxScroll, Math.max(0, targetTop));
    const delta = clampedTarget - startTop;
    if (Math.abs(delta) < 4) {
      scheduleConnectorSync();
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const startTime = performance.now();
      const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      function tick(now) {
        const p = Math.min(1, (now - startTime) / duration);
        container.scrollTop = startTop + delta * easeInOutCubic(p);
        syncConnectors();
        if (p < 1) {
          state.scrollAnimId = requestAnimationFrame(tick);
        } else {
          state.scrollAnimId = null;
          syncConnectors();
          resolve();
        }
      }
      state.scrollAnimId = requestAnimationFrame(tick);
    });
  }

  function smoothRevealElement(el, monotonicDown = true) {
    if (!el) return Promise.resolve();
    const stageRect = els.documentStage.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const relativeTop = elRect.top - stageRect.top + els.documentStage.scrollTop;
    const desiredTop = Math.max(0, relativeTop - stageRect.height * 0.28);
    if (monotonicDown && desiredTop < els.documentStage.scrollTop) {
      scheduleConnectorSync();
      return Promise.resolve();
    }
    return smoothScrollTo(els.documentStage, desiredTop, 620);
  }

  /* -----------------------------------------------------------------------
   * Stepper & Loading Banner
   * ----------------------------------------------------------------------- */
  function updateStepper() {
    els.step1Badge.className = "step-pill " + (state.phase === "idle" ? "active" : "done");
    els.step2Badge.className = "step-pill " + (state.phase === "preview" ? "active" : (state.phase === "running" || state.phase === "done" ? "done" : ""));
    els.step3Badge.className = "step-pill " + (state.phase === "preview" ? "active" : (state.phase === "done" ? "done" : (state.phase === "running" ? "active" : "")));
    els.startReviewBtn.disabled = state.phase === "idle" || state.phase === "running";
  }

  function setBannerState(mode, text, progressPct) {
    if (mode === "hidden") { els.scanBanner.hidden = true; return; }
    els.scanBanner.hidden = false;
    els.scanBannerText.textContent = text;
    if (typeof progressPct === "number") els.scanProgressFill.style.width = `${progressPct}%`;
    if (mode === "running") {
      els.scanBanner.classList.remove("done");
      els.scanSpinner.hidden = false;
      els.scanDoneIcon.hidden = true;
    } else if (mode === "done") {
      els.scanBanner.classList.add("done");
      els.scanSpinner.hidden = true;
      els.scanDoneIcon.hidden = false;
      els.scanProgressFill.style.width = "100%";
    }
  }

  function computeLiveCounts() {
    let conflicts = 0, warnings = 0, verified = 0;
    for (const f of state.latestFindings) {
      const resolved = state.acceptedFindings.has(f.id) || state.reviewedFindings.has(f.id);
      if (resolved || f.severity === "VERIFIED") verified++;
      else if (f.severity === "CONFLICT") conflicts++;
      else warnings++;
    }
    return { conflicts, warnings, verified, total: state.latestFindings.length };
  }

  function refreshSummaryAndClosure() {
    if (!state.latestFindings.length) return;
    const c = computeLiveCounts();
    window.A2UI.buildSummaryMessages("surface-summary", {
      engineLabel: state.engineLabel, auditHash: state.latestHash, completed: c.total, total: c.total,
      conflicts: c.conflicts, warnings: c.warnings, verified: c.verified
    }).forEach(m => processor.processMessage(m));
    if (els.closureSub) {
      els.closureSub.textContent = c.conflicts === 0
        ? `所有冲突已解决（已采纳修订 ${state.acceptedFindings.size} 项，人工核实 ${state.reviewedFindings.size} 项），建议点击「复检修订版文档」完成封存。`
        : `剩余 ${c.conflicts} 处冲突、${c.warnings} 项待核实；采纳建议后左侧原文将即时显示 Redline 修订。`;
    }
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function buildRevisedCleanText() {
    let proto = state.documents.protocol.content;
    let soa = state.documents.soa.content;
    let icf = state.documents.icf.content;
    for (const fid of state.acceptedFindings) {
      const rule = REDLINE_RULES[fid];
      if (!rule) continue;
      proto = proto.replace(rule.target, rule.replacement);
      soa = soa.replace(rule.target, rule.replacement);
      icf = icf.replace(rule.target, rule.replacement);
    }
    return `# Revised Clinical Protocol Package (Clean Version)\n\n## Protocol\n\n${proto}\n\n## Schedule of Assessments (SoA)\n\n${soa}\n\n## Informed Consent Form (ICF)\n\n${icf}\n`;
  }

  async function runReverify() {
    const c = computeLiveCounts();
    setBannerState("running", "正在对修订版文档执行二次确定性复检...", 45);
    await new Promise(r => setTimeout(r, 450));
    const ts = new Date().toISOString();
    const sealHash = await window.ProtocolEngine.sha256Short(`${state.latestHash}|REVERIFY|${c.conflicts}|${ts}`);
    state.latestHash = sealHash;
    state.auditEvents.push({ ts, action: "reverify_sealed", remainingConflicts: c.conflicts, hash: sealHash });
    if (c.conflicts === 0) {
      setBannerState("done", `复检通过：确定性冲突已清零 (0 Conflicts) · 审计链封存 #${sealHash.slice(0, 10)}`, 100);
      els.auditSealBadge.hidden = false;
      els.auditSealBadge.textContent = `✓ 0 Conflicts · 审计链 #${sealHash.slice(0, 8)}`;
      els.closureTitle.textContent = "复检通过 · 修订版文档已满足发布门禁";
    } else {
      setBannerState("done", `复检完成：仍有 ${c.conflicts} 处未解决冲突，建议先采纳或核实后再封存`, 100);
      els.auditSealBadge.hidden = true;
    }
    refreshSummaryAndClosure();
  }

  function exportHtmlReport() {
    const c = computeLiveCounts();
    const rows = state.latestFindings.map(f => {
      const st = state.acceptedFindings.has(f.id) ? "已采纳 Redline" : (state.reviewedFindings.has(f.id) ? "已人工核实" : f.severity);
      const rule = REDLINE_RULES[f.id];
      const diffHtml = rule && state.acceptedFindings.has(f.id)
        ? `<div style="margin-top:6px;font-family:monospace;font-size:12px;"><span style="background:#fee2e2;color:#b91c1c;text-decoration:line-through;padding:2px 4px;">${rule.target}</span> → <span style="background:#dcfce7;color:#166534;padding:2px 4px;font-weight:700;">${rule.replacement}</span></div>`
        : "";
      return `<tr><td><strong>${f.title}</strong><div style="color:#4b5563;font-size:12px;margin-top:4px;">${f.summary}</div>${diffHtml}</td><td>${f.pillarLabel}</td><td>${st}</td><td><code>${f.auditHash}</code></td></tr>`;
    }).join("");
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>QA 审阅与修订报告</title><style>body{font-family:-apple-system,PingFang SC,sans-serif;max-width:960px;margin:32px auto;padding:0 20px;color:#111827;}table{width:100%;border-collapse:collapse;font-size:13px;}th,td{border:1px solid #e5e7eb;padding:10px;text-align:left;vertical-align:top;}th{background:#f8fafc;}</style></head><body><h1>临床方案 QA 审阅与 Redline 修订报告</h1><p style="color:#6b7280;font-size:13px;">生成时间：${new Date().toLocaleString()} · 引擎：${state.engineLabel} · 剩余冲突：${c.conflicts} · 审计哈希：#${state.latestHash}</p><table><thead><tr><th>发现与 Redline 修订对照</th><th>审阅支柱</th><th>决策状态</th><th>审计哈希</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    downloadFile("protocol-qa-revision-report.html", html, "text/html;charset=utf-8");
  }

  /* -----------------------------------------------------------------------
   * A2UI Host & Wire Logging
   * ----------------------------------------------------------------------- */
  function logWireFrame(type, msg) {
    state.wireCount += 1;
    els.wireCount.textContent = `${state.wireCount} frames`;
    const line = document.createElement("div");
    line.className = "wire-line";
    const summary = JSON.stringify(msg);
    line.innerHTML = `<span class="wire-tag ${type}">${type}</span><span></span>`;
    line.querySelector("span:last-child").textContent = summary.length > 260 ? summary.slice(0, 260) + " ..." : summary;
    els.inspectorBody.appendChild(line);
    els.inspectorBody.scrollTop = els.inspectorBody.scrollHeight;
  }

  async function handleA2UIUserAction(action) {
    const { name, context = {} } = action;
    if (name === "locate_span") {
      setLeftViewMode("annotated");
      switchDoc(context.docId || "protocol");
      setTimeout(() => {
        setFocusedFinding(context.findingId);
        const mark = els.docCanvas.querySelector(`.ann-mark[data-finding="${context.findingId}"]`);
        if (mark) smoothRevealElement(mark, false);
      }, 40);
      return;
    }

    const ts = new Date().toTimeString().slice(0, 8);
    const hash = await window.ProtocolEngine.sha256Short(`${ts}|${name}|${context.findingId}`);
    state.latestHash = hash;
    if (name === "mark_reviewed" && context.surfaceId) {
      state.reviewedFindings.add(context.findingId);
      state.auditEvents.push({ ts, action: "mark_reviewed", findingId: context.findingId, hash });
      processor.processMessage({
        dataModelUpdate: {
          surfaceId: context.surfaceId,
          path: "/finding",
          contents: [
            { key: "reviewState", valueString: "reviewed" },
            { key: "ackLabel", valueString: `已核实 (${ts})` },
            { key: "badge", valueString: `已人工核实 · #${hash.slice(0, 8)}` },
            { key: "tone", valueString: "verified" }
          ]
        }
      });
      refreshSummaryAndClosure();
      scheduleConnectorSync();
    } else if (name === "accept_recommendation" && context.surfaceId) {
      const fid = context.findingId;
      if (state.acceptedFindings.has(fid)) {
        state.acceptedFindings.delete(fid);
        state.auditEvents.push({ ts, action: "undo_redline", findingId: fid, hash });
        const orig = state.latestFindings.find(f => f.id === fid);
        const origTone = orig?.severity === "CONFLICT" ? "conflict" : (orig?.severity === "NEEDS_HUMAN_REVIEW" ? "warning" : "verified");
        processor.processMessage({
          dataModelUpdate: {
            surfaceId: context.surfaceId,
            path: "/finding",
            contents: [
              { key: "reviewState", valueString: "pending" },
              { key: "applyLabel", valueString: "采纳建议" },
              { key: "badge", valueString: orig?.badge || "待处理" },
              { key: "tone", valueString: origTone }
            ]
          }
        });
      } else {
        state.acceptedFindings.add(fid);
        state.auditEvents.push({ ts, action: "accept_redline", findingId: fid, hash });
        processor.processMessage({
          dataModelUpdate: {
            surfaceId: context.surfaceId,
            path: "/finding",
            contents: [
              { key: "reviewState", valueString: "accepted" },
              { key: "applyLabel", valueString: "撤销修订" },
              { key: "badge", valueString: `已应用 Redline · #${hash.slice(0, 8)}` },
              { key: "tone", valueString: "verified" }
            ]
          }
        });
        const fObj = state.latestFindings.find(f => f.id === fid);
        if (fObj && fObj.docId !== state.activeDoc) switchDoc(fObj.docId, false);
      }
      renderDocument(state.activeDoc);
      refreshSummaryAndClosure();
      scheduleConnectorSync();
    }
  }

  const processor = new window.A2UI.MessageProcessor({
    onWireFrame: logWireFrame,
    onUserAction: handleA2UIUserAction,
    onCardHover: (fid, entering) => {
      if (state.phase === "running") return;
      setFocusedFinding(entering ? fid : null);
    }
  });
  processor.registerHost("surface-summary", els.a2uiSummaryHost);

  /* -----------------------------------------------------------------------
   * Document Rendering
   * ----------------------------------------------------------------------- */
  function renderSoASvg(showBoxes) {
    els.soaVisionBadge.textContent = showBoxes ? "已检出 4 区域 · 160 mL / 双脚注" : "预览中";
    els.soaSvgStage.innerHTML = `
      <svg viewBox="0 0 760 225" width="100%" style="display:block;border:1px solid #e5e7eb;border-radius:6px;background:#ffffff;">
        <rect x="0" y="0" width="760" height="225" fill="#ffffff"/>
        <text x="18" y="24" font-size="12" font-weight="700" fill="#111827">TABLE 1: SCHEDULE OF ASSESSMENTS (SCANNED PAGE)</text>
        <line x1="16" y1="34" x2="744" y2="34" stroke="#e5e7eb" stroke-width="1"/>
        <text x="20" y="54" font-size="11" font-weight="700" fill="#374151">Assessment</text>
        <text x="220" y="54" font-size="11" font-weight="700" fill="#374151">Screening (-14d)</text>
        <text x="370" y="54" font-size="11" font-weight="700" fill="#374151">Cycle 1 Day 1</text>
        <text x="510" y="54" font-size="11" font-weight="700" fill="#374151">Cycle 1 Day 15</text>
        <text x="645" y="54" font-size="11" font-weight="700" fill="#374151">Cycle 2 Day 1</text>
        <line x1="16" y1="64" x2="744" y2="64" stroke="#f3f4f6" stroke-width="1"/>
        <text x="20" y="88" font-size="11" fill="#4b5563">12-Lead Triplicate ECG</text>
        <text x="252" y="88" font-size="11" fill="#111827">X (a)</text>
        <text x="395" y="88" font-size="11" fill="#111827">Pre / 2h (b)</text>
        <text x="545" y="88" font-size="11" fill="#111827">—</text>
        <text x="678" y="88" font-size="11" fill="#111827">X</text>
        <text x="20" y="124" font-size="11" fill="#4b5563">PK + Safety Blood Vol</text>
        <text x="248" y="124" font-size="11" font-weight="600" fill="#111827">45 mL</text>
        <text x="400" y="124" font-size="11" font-weight="600" fill="#111827">55 mL</text>
        <text x="536" y="124" font-size="11" font-weight="600" fill="#111827">30 mL</text>
        <text x="668" y="124" font-size="11" font-weight="600" fill="#111827">30 mL</text>
        <line x1="16" y1="142" x2="744" y2="142" stroke="#e5e7eb" stroke-width="1"/>
        <text x="20" y="168" font-size="11" fill="#374151">Footnote a: Hold initiation if QTcF &gt; 470 ms on Screening ECG.</text>
        <text x="20" y="196" font-size="11" fill="#374151">Footnote b: Mandatory permanent discontinuation if QTcF &gt;= 501 ms or increase &gt; 60 ms.</text>
        ${showBoxes ? `
          <rect class="soa-bbox" x="208" y="38" width="532" height="24" rx="4" fill="rgba(37,99,235,0.06)" stroke="#2563eb" stroke-width="1.5"/>
          <rect class="soa-bbox" x="14" y="106" width="728" height="30" rx="4" fill="rgba(5,150,105,0.07)" stroke="#059669" stroke-width="1.5"/>
          <rect class="soa-bbox" x="14" y="152" width="728" height="24" rx="4" fill="rgba(220,38,38,0.08)" stroke="#dc2626" stroke-width="1.8"/>
          <rect class="soa-bbox" x="14" y="180" width="728" height="26" rx="4" fill="rgba(217,119,6,0.07)" stroke="#d97706" stroke-width="1.5"/>
        ` : ""}
      </svg>
    `;
  }

  function setLeftViewMode(mode) {
    state.leftViewMode = mode;
    els.modePdfBtn.classList.toggle("active", mode === "pdf");
    els.modeAnnotatedBtn.classList.toggle("active", mode === "annotated");
    if (state.phase === "idle") return;
    if (mode === "pdf" && state.uploadedPdfUrl) {
      els.pdfPreviewWrap.hidden = false;
      els.paperSheet.hidden = true;
    } else {
      els.pdfPreviewWrap.hidden = true;
      els.paperSheet.hidden = false;
    }
    scheduleConnectorSync();
  }

  function renderDocument(docId, newlyAddedFindingId = null) {
    if (!state.documents || !state.documents[docId]) return;
    const savedScroll = els.documentStage.scrollTop;
    const doc = state.documents[docId];
    els.paperTitle.textContent = doc.title;
    els.paperSubtitle.textContent = doc.subtitle;
    els.soaVisualCard.hidden = docId !== "soa";
    if (docId === "soa") renderSoASvg(state.soaBoxesVisible);

    const text = doc.content;
    const spans = [...(state.annotationsByDoc[docId] || [])]
      .filter(s => s.found && s.start >= 0 && s.end > s.start)
      .sort((a, b) => a.start - b.start);

    const clean = [];
    let lastEnd = 0;
    for (const sp of spans) {
      if (sp.start >= lastEnd) { clean.push(sp); lastEnd = sp.end; }
    }

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const sp of clean) {
      if (sp.start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, sp.start)));
      const mark = document.createElement("span");
      const rawText = text.slice(sp.start, sp.end);
      const rule = REDLINE_RULES[sp.findingId];
      const isRedlined = state.acceptedFindings.has(sp.findingId) && rule && rawText.toLowerCase().includes(rule.target.toLowerCase().slice(0, 12));
      if (isRedlined) {
        mark.className = `ann-mark redlined${state.focusedFindingId === sp.findingId ? " focused" : ""}`;
        mark.innerHTML = `<span class="redline-del"></span><span class="redline-ins"></span>`;
        mark.querySelector(".redline-del").textContent = rawText;
        mark.querySelector(".redline-ins").textContent = rule.replacement;
      } else {
        const isNew = newlyAddedFindingId && sp.findingId === newlyAddedFindingId;
        mark.className = `ann-mark tone-${sp.color || "info"}${isNew ? " newly-added" : ""}${state.focusedFindingId === sp.findingId ? " focused" : ""}`;
        mark.textContent = rawText;
      }
      mark.dataset.finding = sp.findingId || "";
      mark.title = `${sp.tag || "Verified"} · Span [${sp.start}:${sp.end}] (${sp.tier})`;
      mark.addEventListener("mouseenter", () => { if (state.phase !== "running") setFocusedFinding(sp.findingId); });
      mark.addEventListener("mouseleave", () => { if (state.phase !== "running") setFocusedFinding(null); });
      mark.addEventListener("click", () => {
        switchRightTab("a2ui");
        setFocusedFinding(sp.findingId);
        const card = document.querySelector(`.a2ui-card[data-finding-id="${sp.findingId}"]`);
        if (card) {
          card.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(scheduleConnectorSync, 280);
        }
      });
      frag.appendChild(mark);
      cursor = sp.end;
    }
    if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));

    els.docCanvas.innerHTML = "";
    els.docCanvas.appendChild(frag);
    els.documentStage.scrollTop = savedScroll;
    scheduleConnectorSync();
  }

  function updateTabCounts() {
    ["protocol", "soa", "icf"].forEach(id => {
      const el = document.getElementById(`count-${id}`);
      if (el) el.textContent = String((state.annotationsByDoc[id] || []).length);
    });
  }

  function switchDoc(docId, resetScroll = false) {
    state.activeDoc = docId;
    els.docTabs.querySelectorAll(".doc-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.doc === docId);
    });
    renderDocument(docId);
    if (resetScroll) els.documentStage.scrollTop = 0;
    scheduleConnectorSync();
  }

  /* -----------------------------------------------------------------------
   * Step 1: Load PDF or Sample -> Preview Only
   * ----------------------------------------------------------------------- */
  async function loadLocalPdfFile(file) {
    if (!file) return;
    if (state.uploadedPdfUrl) URL.revokeObjectURL(state.uploadedPdfUrl);
    state.uploadedPdfUrl = URL.createObjectURL(file);
    state.uploadedPdfName = file.name;

    const extractedText = await window.ProtocolEngine.extractPdfText(file);
    state.documents = JSON.parse(JSON.stringify(window.ProtocolEngine.DEFAULT_DOCUMENTS));
    state.documents.protocol = {
      id: "protocol",
      title: file.name,
      subtitle: `本地 PDF 已加载 (${Math.round(file.size / 1024)} KB) · 预览就绪`,
      content: extractedText
    };
    enterPreviewState(true);
  }

  function loadBuiltInSample() {
    if (state.uploadedPdfUrl) { URL.revokeObjectURL(state.uploadedPdfUrl); state.uploadedPdfUrl = null; }
    state.uploadedPdfName = null;
    state.documents = JSON.parse(JSON.stringify(window.ProtocolEngine.DEFAULT_DOCUMENTS));
    enterPreviewState(false);
  }

  function enterPreviewState(hasNativePdf) {
    state.phase = "preview";
    state.annotationsByDoc = { protocol: [], soa: [], icf: [] };
    state.latestFindings = [];
    state.soaBoxesVisible = false;
    state.focusedFindingId = null;
    state.drawnConnectors.clear();

    els.uploadStage.hidden = true;
    els.docTabs.hidden = false;
    els.viewModeSwitch.hidden = !hasNativePdf;
    els.paperStateChip.textContent = "预览就绪";
    els.paperStateChip.className = "preview-chip";
    setBannerState("hidden");

    if (hasNativePdf) {
      els.pdfFileNameLabel.textContent = state.uploadedPdfName;
      els.pdfFrame.src = state.uploadedPdfUrl;
      setLeftViewMode("pdf");
    } else {
      setLeftViewMode("annotated");
    }

    processor.reset();
    processor.registerHost("surface-summary", els.a2uiSummaryHost);
    els.a2uiFindingsHost.innerHTML = "";
    els.a2uiFindingsHost.appendChild(els.emptyState);
    els.emptyState.hidden = false;
    els.emptyState.querySelector("h3").textContent = "文档预览已就绪";
    els.emptyState.querySelector("p").innerHTML = "确认上方勾选的能力后，点击右上角 <strong>「开始处理」</strong> 启动实时批注、动态曲线关联与 A2UI 审阅发现。";
    els.rightMeta.textContent = "预览就绪 · 等待开始处理";

    switchDoc("protocol", true);
    updateTabCounts();
    updateStepper();
    syncConnectors();
  }

  /* -----------------------------------------------------------------------
   * Step 3: Start Processing -> Smooth Scroll + Animated Curves + Clean Stop
   * ----------------------------------------------------------------------- */
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  async function startReview() {
    if (state.phase === "idle" || state.phase === "running" || !state.documents) return;
    const selectedPillars = Array.from(document.querySelectorAll(".pillar-chip input:checked")).map(i => i.value);
    if (!selectedPillars.length) return;

    state.phase = "running";
    state.annotationsByDoc = { protocol: [], soa: [], icf: [] };
    state.soaBoxesVisible = false;
    state.drawnConnectors.clear();
    state.focusedFindingId = null;
    updateStepper();
    setLeftViewMode("annotated");
    switchDoc("protocol", true);
    switchRightTab("a2ui");

    els.paperStateChip.textContent = "正在审阅...";
    els.paperStateChip.className = "preview-chip running";
    els.emptyState.hidden = true;
    els.a2uiFindingsHost.innerHTML = "";
    processor.reset();
    processor.registerHost("surface-summary", els.a2uiSummaryHost);
    setBannerState("running", "正在初始化 4B 审阅引擎...", 5);
    els.rightMeta.textContent = "实时流式审阅中...";

    const delay = Number(els.animSpeed.value || 650);
    const engineMode = els.engineMode.value;
    const { findings, live4bActive } = await window.ProtocolEngine.analyze(state.documents, selectedPillars, { engineMode });
    state.latestFindings = findings;

    const engineLabel = live4bActive ? "真实本地 4B GGUF" : "离线 4B 确定性演示引擎";
    state.engineLabel = engineLabel;
    state.acceptedFindings.clear();
    state.reviewedFindings.clear();
    state.auditEvents = [];
    if (els.closureBar) els.closureBar.hidden = true;
    if (els.auditSealBadge) els.auditSealBadge.hidden = true;
    let conflicts = 0, warnings = 0, verified = 0;

    window.A2UI.buildSummaryMessages("surface-summary", {
      engineLabel, auditHash: "00000000000000", completed: 0, total: findings.length, conflicts: 0, warnings: 0, verified: 0
    }).forEach(m => processor.processMessage(m));

    for (let i = 0; i < findings.length; i++) {
      const f = findings[i];
      state.latestHash = f.auditHash;
      setBannerState("running", `正在处理 [${i + 1}/${findings.length}] ${f.pillarLabel}...`, Math.round(((i + 0.35) / findings.length) * 100));

      if (state.activeDoc !== f.docId) {
        switchDoc(f.docId, true);
        await sleep(160);
      }

      for (const sp of f.spans || []) state.annotationsByDoc[f.docId].push({ ...sp, findingId: f.id });
      if (f.crossDocSpans) {
        for (const [docKey, list] of Object.entries(f.crossDocSpans)) {
          for (const sp of list) state.annotationsByDoc[docKey].push({ ...sp, findingId: f.id });
        }
      }
      if (f.docId === "soa") state.soaBoxesVisible = true;
      updateTabCounts();
      renderDocument(f.docId, f.id);

      // Smooth upward scroll to reveal the newly highlighted span
      const targetMark = els.docCanvas.querySelector(`.ann-mark[data-finding="${f.id}"]`);
      if (targetMark) await smoothRevealElement(targetMark, true);
      await sleep(delay * 0.3);

      // Render right-pane A2UI card and scroll right pane smoothly to align
      const slot = document.createElement("div");
      slot.className = "a2ui-surface-slot";
      els.a2uiFindingsHost.appendChild(slot);
      processor.registerHost(`surface-${f.id}`, slot);
      window.A2UI.buildFindingMessages(f).forEach(m => processor.processMessage(m));

      const cardEl = slot.querySelector(".a2ui-card");
      if (cardEl) {
        const rightRect = els.a2uiTabPanel.getBoundingClientRect();
        const cardRect = cardEl.getBoundingClientRect();
        const relY = cardRect.top - rightRect.top + els.a2uiTabPanel.scrollTop;
        els.a2uiTabPanel.scrollTo({ top: Math.max(0, relY - 90), behavior: "smooth" });
      }

      // Focus this pair & trigger animated Bézier curve draw!
      setFocusedFinding(f.id);

      if (f.severity === "CONFLICT") conflicts++;
      else if (f.severity === "NEEDS_HUMAN_REVIEW") warnings++;
      else verified++;

      window.A2UI.buildSummaryMessages("surface-summary", {
        engineLabel, auditHash: f.auditHash, completed: i + 1, total: findings.length, conflicts, warnings, verified
      }).forEach(m => processor.processMessage(m));

      setBannerState("running", `已完成 [${i + 1}/${findings.length}] ${f.pillarLabel}`, Math.round(((i + 1) / findings.length) * 100));
      await sleep(delay * 0.55);
      syncConnectors();
    }

    // Done: stop loading spinner completely, switch back to Protocol & keep curves live!
    state.phase = "done";
    updateStepper();
    els.paperStateChip.textContent = "审阅已完成";
    els.paperStateChip.className = "preview-chip done";
    setBannerState("done", `处理完成：发现 ${conflicts} 处确定性冲突、${warnings} 项人工核实、${verified} 项合规通过`, 100);
    els.rightMeta.textContent = `已完成 · ${findings.length} 项发现`;
    if (els.closureBar) els.closureBar.hidden = false;
    refreshSummaryAndClosure();

    switchDoc("protocol", true);
    els.a2uiTabPanel.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(() => {
      setFocusedFinding(null);
      syncConnectors();
    }, 350);

    appendAssistantChatTurn(
      `审阅已完成，共扫描 ${findings.length} 个能力项：\n- 确定性冲突：${conflicts} 项\n- 需人工核实：${warnings} 项\n- 合规通过：${verified} 项`,
      `本次共识别 **${conflicts} 处确定性冲突** 与 **${warnings} 项人工核实项**。可以直接在下方提问，或悬停左右两侧高亮查看动态关联曲线。`,
      live4bActive ? "真实本地 4B" : "离线演示引擎"
    );
  }

  /* -----------------------------------------------------------------------
   * Right Tabs & Thinking Chat
   * ----------------------------------------------------------------------- */
  function switchRightTab(tabName) {
    state.activeRightTab = tabName;
    document.querySelectorAll(".right-tab").forEach(t => t.classList.toggle("active", t.dataset.rtab === tabName));
    els.a2uiTabPanel.hidden = tabName !== "a2ui";
    els.chatTabPanel.hidden = tabName !== "chat";
    scheduleConnectorSync();
  }

  function appendUserChatTurn(text) {
    const div = document.createElement("div");
    div.className = "chat-msg user";
    div.innerHTML = `<div class="chat-role">你</div><div class="chat-answer"></div>`;
    div.querySelector(".chat-answer").textContent = text;
    els.chatMessages.appendChild(div);
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  }

  function appendAssistantChatTurn(thinkInit = "", answerInit = "", engineTag = "离线演示引擎") {
    const div = document.createElement("div");
    div.className = "chat-msg assistant";
    div.innerHTML = `
      <div class="chat-role">4B 审阅助手 <span class="chat-engine-tag"></span></div>
      <details class="thinking-box" open>
        <summary>Thinking · 推理过程</summary>
        <div class="thinking-body"></div>
      </details>
      <div class="chat-answer"></div>
    `;
    div.querySelector(".chat-engine-tag").textContent = engineTag;
    const thinkEl = div.querySelector(".thinking-body");
    const ansEl = div.querySelector(".chat-answer");
    thinkEl.textContent = thinkInit;
    ansEl.textContent = answerInit;
    els.chatMessages.appendChild(div);
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
    return { thinkEl, ansEl, tagEl: div.querySelector(".chat-engine-tag") };
  }

  async function sendChatQuestion(question) {
    const q = (question || "").trim();
    if (!q) return;
    switchRightTab("chat");
    appendUserChatTurn(q);
    els.chatInput.value = "";
    els.chatSendBtn.disabled = true;

    const docs = state.documents || window.ProtocolEngine.DEFAULT_DOCUMENTS;
    const { thinkEl, ansEl, tagEl } = appendAssistantChatTurn("", "", state.live4bOnline && els.engineMode.value === "local-4b" ? "真实本地 4B" : "离线演示引擎");

    const res = await window.ProtocolEngine.streamChatWithThinking({
      question: q,
      documents: docs,
      findings: state.latestFindings,
      engineMode: els.engineMode.value,
      onThink: (chunk) => { thinkEl.textContent += chunk; els.chatMessages.scrollTop = els.chatMessages.scrollHeight; },
      onAnswer: (chunk) => { ansEl.textContent += chunk; els.chatMessages.scrollTop = els.chatMessages.scrollHeight; }
    });
    tagEl.textContent = res.usedLive4B ? "真实本地 4B" : "离线演示引擎";
    els.chatSendBtn.disabled = false;
  }

  function resetAll() {
    if (state.scrollAnimId) cancelAnimationFrame(state.scrollAnimId);
    state.phase = "idle";
    state.documents = null;
    if (state.uploadedPdfUrl) { URL.revokeObjectURL(state.uploadedPdfUrl); state.uploadedPdfUrl = null; }
    state.annotationsByDoc = { protocol: [], soa: [], icf: [] };
    state.latestFindings = [];
    state.soaBoxesVisible = false;
    state.focusedFindingId = null;
    state.drawnConnectors.clear();

    els.uploadStage.hidden = false;
    els.pdfPreviewWrap.hidden = true;
    els.paperSheet.hidden = true;
    els.docTabs.hidden = true;
    els.viewModeSwitch.hidden = true;
    setBannerState("hidden");
    processor.reset();
    processor.registerHost("surface-summary", els.a2uiSummaryHost);
    els.a2uiFindingsHost.innerHTML = "";
    els.a2uiFindingsHost.appendChild(els.emptyState);
    els.emptyState.hidden = false;
    els.rightMeta.textContent = "请先选择 PDF 或载入示例";
    updateStepper();
    syncConnectors();
  }

  async function refreshLocal4BStatus() {
    const res = await window.ProtocolEngine.probeLocal4B();
    state.live4bOnline = res.reachable;
    els.llamaStatusDot.className = "status-dot " + (res.reachable ? "online" : "offline");
    els.modelStatusPill.classList.toggle("online", res.reachable);
    els.modelStatusText.textContent = res.reachable ? "真实本地 4B 已连接 (8080)" : "离线演示引擎（未连真实 4B）";
    els.chatEngineTag.textContent = res.reachable ? "真实本地 4B 可用" : "离线演示引擎";
    if (res.reachable) els.engineMode.value = "local-4b";
  }

  /* -----------------------------------------------------------------------
   * Scroll / Resize Listeners for Zero-Drift Connectors
   * ----------------------------------------------------------------------- */
  els.documentStage.addEventListener("scroll", scheduleConnectorSync, { passive: true });
  els.a2uiTabPanel.addEventListener("scroll", scheduleConnectorSync, { passive: true });
  els.a2uiTabPanel.addEventListener("toggle", scheduleConnectorSync, true);
  window.addEventListener("resize", scheduleConnectorSync, { passive: true });

  [els.pdfFileInput, els.pdfFileInputHero].forEach(inp => {
    inp.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (f) loadLocalPdfFile(f);
      inp.value = "";
    });
  });

  els.dropzone.addEventListener("dragover", (e) => { e.preventDefault(); els.dropzone.classList.add("dragover"); });
  els.dropzone.addEventListener("dragleave", () => els.dropzone.classList.remove("dragover"));
  els.dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("dragover");
    const f = e.dataTransfer?.files?.[0];
    if (f && f.name.toLowerCase().endsWith(".pdf")) loadLocalPdfFile(f);
  });

  els.loadSampleBtn.addEventListener("click", loadBuiltInSample);
  els.loadSampleHeroBtn.addEventListener("click", loadBuiltInSample);
  els.modePdfBtn.addEventListener("click", () => setLeftViewMode("pdf"));
  els.modeAnnotatedBtn.addEventListener("click", () => setLeftViewMode("annotated"));

  els.docTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".doc-tab");
    if (btn) { setLeftViewMode("annotated"); switchDoc(btn.dataset.doc, false); }
  });

  document.querySelectorAll(".pillar-chip input").forEach(cb => {
    cb.addEventListener("change", () => cb.closest(".pillar-chip").classList.toggle("active", cb.checked));
  });

  document.querySelectorAll(".right-tab").forEach(t => {
    t.addEventListener("click", () => switchRightTab(t.dataset.rtab));
  });

  els.chatForm.addEventListener("submit", (e) => { e.preventDefault(); sendChatQuestion(els.chatInput.value); });
  document.querySelectorAll(".quick-q").forEach(btn => {
    btn.addEventListener("click", () => sendChatQuestion(btn.dataset.q));
  });

  els.reverifyBtn?.addEventListener("click", runReverify);
  els.exportReportBtn?.addEventListener("click", exportHtmlReport);
  els.exportCleanBtn?.addEventListener("click", () => downloadFile("revised-protocol-clean.md", buildRevisedCleanText(), "text/markdown;charset=utf-8"));
  els.exportUsdmBtn?.addEventListener("click", () => {
    const f = state.latestFindings.find(x => x.usdmPayload);
    downloadFile("usdm-v4-study-design.json", JSON.stringify(f?.usdmPayload || { usdmVersion: "4.0.0" }, null, 2), "application/json;charset=utf-8");
  });
  els.exportSqlBtn?.addEventListener("click", () => {
    const f = state.latestFindings.find(x => x.omopSql);
    downloadFile("omop-cdm-v54-feasibility.sql", f?.omopSql || "-- Run P5 first", "text/sql;charset=utf-8");
  });
  els.exportAuditBtn?.addEventListener("click", () => {
    downloadFile("protocol-qa-audit-trail.json", JSON.stringify({ generatedAt: new Date().toISOString(), finalAuditHash: state.latestHash, counts: computeLiveCounts(), events: state.auditEvents }, null, 2), "application/json;charset=utf-8");
  });
  els.startReviewBtn.addEventListener("click", startReview);
  els.resetBtn.addEventListener("click", resetAll);
  els.modelStatusPill.addEventListener("click", refreshLocal4BStatus);
  els.toggleInspectorBtn.addEventListener("click", () => { els.inspectorDrawer.hidden = !els.inspectorDrawer.hidden; scheduleConnectorSync(); });
  els.closeInspectorBtn.addEventListener("click", () => { els.inspectorDrawer.hidden = true; scheduleConnectorSync(); });
  els.clearWireBtn.addEventListener("click", () => { els.inspectorBody.innerHTML = ""; state.wireCount = 0; els.wireCount.textContent = "0 frames"; });

  updateStepper();
  refreshLocal4BStatus();
})();
