/**
 * ProtocolLens Studio - Canonical A2UI v0.8 Declarative Protocol Engine
 * Clean, problem-first rendering with collapsible secondary evidence panels.
 */

window.A2UI = (() => {
  class MessageProcessor {
    constructor({ onWireFrame, onUserAction, onCardHover }) {
      this.surfaces = new Map();
      this.hosts = new Map();
      this.onWireFrame = onWireFrame || (() => {});
      this.onUserAction = onUserAction || (() => {});
      this.onCardHover = onCardHover || (() => {});
    }

    registerHost(surfaceId, containerEl) {
      this.hosts.set(surfaceId, containerEl);
    }

    reset() {
      this.surfaces.clear();
      this.hosts.forEach((el) => { el.innerHTML = ""; });
    }

    processMessage(msg) {
      const type = Object.keys(msg)[0];
      this.onWireFrame(type, msg);

      if (msg.surfaceUpdate) {
        const { surfaceId, components } = msg.surfaceUpdate;
        const surface = this._ensureSurface(surfaceId);
        for (const item of components || []) {
          surface.components.set(item.id, item.component);
        }
      } else if (msg.dataModelUpdate) {
        const { surfaceId, path = "/", contents = [] } = msg.dataModelUpdate;
        const surface = this._ensureSurface(surfaceId);
        this._applyDataUpdate(surface.dataModel, path, contents);
        if (surface.ready) this.renderSurface(surfaceId);
      } else if (msg.beginRendering) {
        const { surfaceId, root } = msg.beginRendering;
        const surface = this._ensureSurface(surfaceId);
        surface.rootId = root;
        surface.ready = true;
        this.renderSurface(surfaceId);
      } else if (msg.deleteSurface) {
        const { surfaceId } = msg.deleteSurface;
        this.surfaces.delete(surfaceId);
        const host = this.hosts.get(surfaceId);
        if (host) host.remove();
        this.hosts.delete(surfaceId);
      }
    }

    _ensureSurface(surfaceId) {
      if (!this.surfaces.has(surfaceId)) {
        this.surfaces.set(surfaceId, { id: surfaceId, rootId: null, ready: false, components: new Map(), dataModel: {} });
      }
      return this.surfaces.get(surfaceId);
    }

    _applyDataUpdate(model, path, contents) {
      const segs = path.split("/").filter(Boolean);
      let cursor = model;
      for (const seg of segs) {
        if (!cursor[seg] || typeof cursor[seg] !== "object") cursor[seg] = {};
        cursor = cursor[seg];
      }
      for (const entry of contents) {
        if (entry.valueString !== undefined) cursor[entry.key] = entry.valueString;
        else if (entry.valueNumber !== undefined) cursor[entry.key] = entry.valueNumber;
        else if (entry.valueBoolean !== undefined) cursor[entry.key] = entry.valueBoolean;
        else if (entry.valueJson !== undefined) cursor[entry.key] = entry.valueJson;
      }
    }

    _resolveValue(surface, descriptor) {
      if (descriptor === null || descriptor === undefined) return "";
      if (typeof descriptor !== "object") return descriptor;
      if (descriptor.literalString !== undefined) return descriptor.literalString;
      if (descriptor.path) {
        const segs = descriptor.path.split("/").filter(Boolean);
        let cur = surface.dataModel;
        for (const s of segs) {
          if (cur && typeof cur === "object" && s in cur) cur = cur[s];
          else return "";
        }
        return cur;
      }
      return "";
    }

    renderSurface(surfaceId) {
      const surface = this.surfaces.get(surfaceId);
      const host = this.hosts.get(surfaceId);
      if (!surface || !surface.ready || !surface.rootId || !host) return;
      host.innerHTML = "";
      const node = this._renderComponent(surface, surface.rootId);
      if (node) host.appendChild(node);
    }

    _renderComponent(surface, compId) {
      const def = surface.components.get(compId);
      if (!def) return null;
      const type = Object.keys(def)[0];
      const props = def[type] || {};

      switch (type) {
        case "Column": {
          const el = document.createElement("div");
          el.className = "a2ui-col";
          this._appendChildren(surface, el, props.children?.explicitList);
          return el;
        }
        case "Row": {
          const el = document.createElement("div");
          el.className = props.variant === "actions" ? "a2ui-actions-row" : "a2ui-row";
          this._appendChildren(surface, el, props.children?.explicitList);
          return el;
        }
        case "Card": {
          const tone = this._resolveValue(surface, props.tone) || "info";
          const status = this._resolveValue(surface, props.status) || "pending";
          const findingId = this._resolveValue(surface, { path: "/finding/id" }) || "";
          const el = document.createElement("div");
          el.className = `a2ui-card tone-${tone} state-${status}`;
          el.dataset.surfaceId = surface.id;
          el.dataset.findingId = findingId;
          el.addEventListener("mouseenter", () => this.onCardHover(findingId, true));
          el.addEventListener("mouseleave", () => this.onCardHover(findingId, false));
          this._appendChildren(surface, el, props.children?.explicitList);
          return el;
        }
        case "Badge": {
          const label = this._resolveValue(surface, props.label);
          const tone = this._resolveValue(surface, props.tone) || "neutral";
          const el = document.createElement("span");
          el.className = `a2ui-badge tone-${tone}`;
          el.textContent = label;
          return el;
        }
        case "Text": {
          const text = this._resolveValue(surface, props.text);
          const hint = props.usageHint || "body";
          const el = document.createElement(hint === "h3" ? "h3" : "p");
          el.className = hint === "h3" ? "a2ui-h3" : "a2ui-body";
          el.textContent = text;
          return el;
        }
        case "MetricGrid": {
          const items = this._resolveValue(surface, props.items) || [];
          const grid = document.createElement("div");
          grid.className = "a2ui-metric-grid";
          for (const item of items) {
            const tile = document.createElement("div");
            tile.className = `a2ui-metric-tile ${item.tone ? "tone-" + item.tone : ""}`;
            tile.innerHTML = `<div class="a2ui-metric-label"></div><div class="a2ui-metric-value"></div>`;
            tile.querySelector(".a2ui-metric-label").textContent = item.label;
            tile.querySelector(".a2ui-metric-value").textContent = item.value;
            grid.appendChild(tile);
          }
          return grid;
        }
        case "SafetyMatrix": {
          const title = this._resolveValue(surface, props.title);
          const data = this._resolveValue(surface, props.data) || { drugs: [], ctcae: [] };
          const details = document.createElement("details");
          details.className = "a2ui-details";
          const sum = document.createElement("summary");
          sum.textContent = `展开 ${title} (${(data.drugs || []).length} 项药物 / ${(data.ctcae || []).length} 项 CTCAE)`;
          details.appendChild(sum);

          const table = document.createElement("table");
          table.className = "a2ui-table";
          table.innerHTML = `<thead><tr><th>项目</th><th>等级</th><th>确定性依据</th></tr></thead><tbody></tbody>`;
          const tbody = table.querySelector("tbody");
          for (const d of data.drugs || []) {
            const tr = document.createElement("tr");
            tr.innerHTML = `<td><strong>${d.drug}</strong></td><td><span class="a2ui-badge tone-${d.severity === "CRITICAL" ? "conflict" : "warning"}">${d.severity}</span></td><td>${d.cls} — ${d.mechanism}</td>`;
            tbody.appendChild(tr);
          }
          for (const c of data.ctcae || []) {
            const tr = document.createElement("tr");
            tr.innerHTML = `<td><strong>${c.term}</strong></td><td><span class="a2ui-badge tone-info">CTCAE v6</span></td><td>G1: ${c.g1} · G2: ${c.g2} · G3: ${c.g3}</td>`;
            tbody.appendChild(tr);
          }
          details.appendChild(table);
          return details;
        }
        case "UsdmPanel": {
          const title = this._resolveValue(surface, props.title);
          const data = this._resolveValue(surface, props.data) || { sdtmDomains: [] };
          const details = document.createElement("details");
          details.className = "a2ui-details";
          const sum = document.createElement("summary");
          sum.textContent = `展开 ${title} (${data.usdmVersion || "4.0.0"} · 5/5 PASS)`;
          details.appendChild(sum);

          const table = document.createElement("table");
          table.className = "a2ui-table";
          table.innerHTML = `<thead><tr><th>SDTM 域</th><th>行数</th><th>状态</th><th>说明</th></tr></thead><tbody></tbody>`;
          const tbody = table.querySelector("tbody");
          for (const row of data.sdtmDomains || []) {
            const tr = document.createElement("tr");
            tr.innerHTML = `<td><strong>${row.domain}</strong></td><td>${row.rows}</td><td><span class="a2ui-badge tone-verified">${row.status}</span></td><td>${row.desc}</td>`;
            tbody.appendChild(tr);
          }
          details.appendChild(table);
          return details;
        }
        case "CodeBlock": {
          const title = this._resolveValue(surface, props.title);
          const code = this._resolveValue(surface, props.code);
          const details = document.createElement("details");
          details.className = "a2ui-details";
          const sum = document.createElement("summary");
          sum.textContent = `展开 ${title}`;
          const pre = document.createElement("pre");
          pre.className = "a2ui-code";
          pre.textContent = code;
          details.appendChild(sum);
          details.appendChild(pre);
          return details;
        }
        case "Callout": {
          const label = this._resolveValue(surface, props.label);
          const text = this._resolveValue(surface, props.text);
          const el = document.createElement("div");
          el.className = "a2ui-callout";
          const strong = document.createElement("strong");
          strong.textContent = label + "：";
          el.appendChild(strong);
          el.appendChild(document.createTextNode(text));
          return el;
        }
        case "Button": {
          const label = this._resolveValue(surface, props.label);
          const variant = props.variant || "ghost";
          const btn = document.createElement("button");
          btn.className = `btn btn-xs btn-${variant}`;
          btn.textContent = label;
          btn.addEventListener("click", () => {
            const actionDef = props.action || {};
            const ctx = {};
            for (const entry of actionDef.context || []) {
              ctx[entry.key] = this._resolveValue(surface, entry.value);
            }
            const userActionMsg = {
              userAction: {
                name: actionDef.name || "click",
                surfaceId: surface.id,
                sourceComponentId: compId,
                timestamp: new Date().toISOString(),
                context: ctx
              }
            };
            this.onWireFrame("userAction", userActionMsg);
            this.onUserAction(userActionMsg.userAction);
          });
          return btn;
        }
        default:
          return null;
      }
    }

    _appendChildren(surface, parent, idList = []) {
      for (const childId of idList || []) {
        const childEl = this._renderComponent(surface, childId);
        if (childEl) parent.appendChild(childEl);
      }
    }
  }

  function buildSummaryMessages(surfaceId, stats) {
    return [
      {
        surfaceUpdate: {
          surfaceId,
          components: [
            { id: "summary-root", component: { Column: { children: { explicitList: ["summary-row", "summary-kpis"] } } } },
            { id: "summary-row", component: { Row: { children: { explicitList: ["engine-badge", "hash-badge"] } } } },
            { id: "engine-badge", component: { Badge: { label: { path: "/summary/engine" }, tone: "info" } } },
            { id: "hash-badge", component: { Badge: { label: { path: "/summary/auditChain" }, tone: "neutral" } } },
            { id: "summary-kpis", component: { MetricGrid: { items: { path: "/summary/kpis" } } } }
          ]
        }
      },
      {
        dataModelUpdate: {
          surfaceId,
          path: "/summary",
          contents: [
            { key: "engine", valueString: stats.engineLabel },
            { key: "auditChain", valueString: `审计链 #${stats.auditHash}` },
            {
              key: "kpis",
              valueJson: [
                { label: "审阅进度", value: `${stats.completed}/${stats.total}`, tone: "info" },
                { label: "确定性冲突", value: String(stats.conflicts), tone: "conflict" },
                { label: "需人工核实", value: String(stats.warnings), tone: "warning" },
                { label: "合规通过", value: String(stats.verified), tone: "verified" }
              ]
            }
          ]
        }
      },
      { beginRendering: { surfaceId, root: "summary-root" } }
    ];
  }

  function buildFindingMessages(finding) {
    const sid = `surface-${finding.id}`;
    const fid = finding.id;
    const toneMap = { CONFLICT: "conflict", NEEDS_HUMAN_REVIEW: "warning", VERIFIED: "verified" };
    const tone = toneMap[finding.severity] || "info";

    const children = [`${fid}-top`, `${fid}-title`, `${fid}-summary`, `${fid}-metrics`];
    const components = [
      { id: `${fid}-card`, component: { Card: { tone: { path: "/finding/tone" }, status: { path: "/finding/reviewState" }, children: { explicitList: children } } } },
      { id: `${fid}-top`, component: { Row: { children: { explicitList: [`${fid}-sev`, `${fid}-pillar`] } } } },
      { id: `${fid}-sev`, component: { Badge: { label: { path: "/finding/badge" }, tone: { path: "/finding/tone" } } } },
      { id: `${fid}-pillar`, component: { Badge: { label: { path: "/finding/pillarLabel" }, tone: "neutral" } } },
      { id: `${fid}-title`, component: { Text: { text: { path: "/finding/title" }, usageHint: "h3" } } },
      { id: `${fid}-summary`, component: { Text: { text: { path: "/finding/summary" }, usageHint: "body" } } },
      { id: `${fid}-metrics`, component: { MetricGrid: { items: { path: "/finding/metrics" } } } }
    ];

    if (finding.safetyTable) {
      children.push(`${fid}-safety`);
      components.push({
        id: `${fid}-safety`,
        component: { SafetyMatrix: { title: { literalString: "DailyMed SPL 与 CTCAE v6.0 证据表" }, data: { path: "/finding/safetyTable" } } }
      });
    }
    if (finding.usdmPayload) {
      children.push(`${fid}-usdm`);
      components.push({
        id: `${fid}-usdm`,
        component: { UsdmPanel: { title: { literalString: "USDM v4.0 + SDTM 5 域明细" }, data: { path: "/finding/usdmPayload" } } }
      });
    }
    if (finding.omopSql) {
      children.push(`${fid}-sql`);
      components.push({
        id: `${fid}-sql`,
        component: { CodeBlock: { title: { literalString: "LOINC-OMOP CDM v5.4 可行性 SQL" }, code: { path: "/finding/omopSql" } } }
      });
    }

    children.push(`${fid}-rec`, `${fid}-actions`);
    components.push(
      { id: `${fid}-rec`, component: { Callout: { label: { literalString: "建议修订" }, text: { path: "/finding/recommendation" } } } },
      { id: `${fid}-actions`, component: { Row: { variant: "actions", children: { explicitList: [`${fid}-btn-locate`, `${fid}-btn-ack`, `${fid}-btn-apply`] } } } },
      {
        id: `${fid}-btn-locate`,
        component: {
          Button: {
            label: { literalString: "定位原文" },
            variant: "ghost",
            action: {
              name: "locate_span",
              context: [
                { key: "findingId", value: { literalString: fid } },
                { key: "docId", value: { literalString: finding.docId } }
              ]
            }
          }
        }
      },
      {
        id: `${fid}-btn-ack`,
        component: {
          Button: {
            label: { path: "/finding/ackLabel" },
            variant: "ghost",
            action: {
              name: "mark_reviewed",
              context: [
                { key: "findingId", value: { literalString: fid } },
                { key: "surfaceId", value: { literalString: sid } }
              ]
            }
          }
        }
      },
      {
        id: `${fid}-btn-apply`,
        component: {
          Button: {
            label: { path: "/finding/applyLabel" },
            variant: "secondary",
            action: {
              name: "accept_recommendation",
              context: [
                { key: "findingId", value: { literalString: fid } },
                { key: "surfaceId", value: { literalString: sid } }
              ]
            }
          }
        }
      }
    );

    const contents = [
      { key: "id", valueString: fid },
      { key: "pillarLabel", valueString: finding.pillarLabel },
      { key: "badge", valueString: finding.badge },
      { key: "tone", valueString: tone },
      { key: "title", valueString: finding.title },
      { key: "summary", valueString: finding.summary },
      { key: "metrics", valueJson: finding.metrics },
      { key: "recommendation", valueString: finding.recommendation },
      { key: "reviewState", valueString: "pending" },
      { key: "ackLabel", valueString: "标记已核实" },
      { key: "applyLabel", valueString: "采纳建议" }
    ];
    if (finding.safetyTable) contents.push({ key: "safetyTable", valueJson: finding.safetyTable });
    if (finding.usdmPayload) contents.push({ key: "usdmPayload", valueJson: finding.usdmPayload });
    if (finding.omopSql) contents.push({ key: "omopSql", valueString: finding.omopSql });

    return [
      { surfaceUpdate: { surfaceId: sid, components } },
      { dataModelUpdate: { surfaceId: sid, path: "/finding", contents } },
      { beginRendering: { surfaceId: sid, root: `${fid}-card` } }
    ];
  }

  return { MessageProcessor, buildSummaryMessages, buildFindingMessages };
})();
