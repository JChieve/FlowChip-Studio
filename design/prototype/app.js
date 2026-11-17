// FlowChip Studio 原型交互（仅用于演示视觉与状态，不含业务逻辑）
(() => {
  const body = document.body;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  // 主题：跟随系统，可手动切换
  const saved = localStorage.getItem("fc-theme");
  const prefersDark = matchMedia("(prefers-color-scheme: dark)").matches;
  setTheme(saved || (prefersDark ? "dark" : "light"));
  function setTheme(t) {
    body.dataset.theme = t;
    $$(".theme-icon use").forEach(u => u.setAttribute("href", t === "dark" ? "#i-sun" : "#i-moon"));
    localStorage.setItem("fc-theme", t);
  }

  // 视图切换
  function setView(v) {
    body.classList.toggle("view-home", v === "home");
    body.classList.toggle("view-workspace", v === "workspace");
  }
  if (location.hash === "#home") setView("home");

  // 全局动作
  document.addEventListener("click", e => {
    const a = e.target.closest("[data-action]");
    if (!a) return;
    const act = a.dataset.action;
    if (act === "toggle-theme") setTheme(body.dataset.theme === "dark" ? "light" : "dark");
    if (act === "toggle-sidebar") body.classList.toggle("sidebar-collapsed");
    if (act === "toggle-panel") body.classList.toggle("panel-hidden");
    if (act === "go-home") { setView("home"); $("#home-input").focus(); }
    if (act === "approve") approve();
    if (act === "reject") decide("已拒绝该建议", "badge");
  });

  // Ctrl/⌘ + K 新建
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault(); setView("home"); $("#home-input").focus();
    }
  });

  // 首页输入
  const input = $("#home-input"), send = $("#home-send");
  const sync = () => {
    send.disabled = !input.value.trim();
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 240) + "px";
  };
  input.addEventListener("input", sync);
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) send.click(); }
  });
  send.addEventListener("click", () => setView("workspace"));
  $$(".tpl").forEach(t => t.addEventListener("click", () => { input.value = t.dataset.prompt; sync(); input.focus(); }));

  // 推理折叠
  $$("[data-collapsible] .reasoning-head").forEach(h =>
    h.addEventListener("click", () => h.parentElement.classList.toggle("open")));

  // 面板 Tab
  $$(".tab").forEach(tab => tab.addEventListener("click", () => {
    $$(".tab").forEach(t => t.classList.toggle("active", t === tab));
    $$(".pane").forEach(p => p.classList.toggle("active", p.dataset.pane === tab.dataset.tab));
  }));

  // 审批流演示
  function decide(text, cls) {
    $("#approval-foot").innerHTML =
      `<span class="hint"></span><span class="decided"><svg class="icon icon-sm"><use href="#i-check"/></svg>${text}</span>`;
    $("#approval .card-head .badge").className = cls;
    $("#approval .card-head .badge").textContent = text.includes("拒绝") ? "已拒绝" : "已批准";
  }

  function approve() {
    decide("你已批准 · 刚刚", "badge badge-success");
    const box = $("#v2-run");
    box.innerHTML = `
      <div class="tool-list fade-in">
        <div class="tool" id="t-cad">
          <div class="tool-head">
            <span class="tool-icon"><svg class="icon icon-sm"><use href="#i-cube"/></svg></span>
            <div><div class="tool-title">生成 CAD 几何 · v2</div><div class="tool-meta mono">build_cad → 正在绘制流道轮廓</div></div>
            <span class="tool-status run"><span class="spinner"></span>运行中</span>
          </div>
        </div>
      </div>`;
    setStage(2);
    setTimeout(() => {
      $("#t-cad .tool-meta").textContent = "build_cad → geo_8c21 · DXF / DWG / STEP";
      $("#t-cad .tool-status").outerHTML = `<span class="tool-status ok"><svg class="icon icon-sm"><use href="#i-check-circle"/></svg>1.9 s</span>`;
      $(".tool-list", box).insertAdjacentHTML("beforeend", `
        <div class="tool fade-in" id="t-sim">
          <div class="tool-head">
            <span class="tool-icon"><svg class="icon icon-sm"><use href="#i-wave"/></svg></span>
            <div><div class="tool-title">COMSOL 层流仿真 · v2</div><div class="tool-meta mono">job_0193 · 网格划分</div></div>
            <span class="tool-status run"><span class="spinner"></span><span class="pct">8%</span></span>
          </div>
          <div class="tool-progress"><i style="width:8%"></i></div>
        </div>`);
      setStage(3);
      let p = 8;
      const phases = [[30, "网格划分"], [70, "求解中 · 迭代 12/40"], [95, "求解中 · 残差 1e-6"], [100, "导出结果"]];
      const tick = setInterval(() => {
        p = Math.min(100, p + 4);
        const ph = phases.find(([lim]) => p <= lim);
        $("#t-sim .pct").textContent = p + "%";
        $("#t-sim .tool-progress i").style.width = p + "%";
        $("#t-sim .tool-meta").textContent = "job_0193 · " + ph[1];
        if (p >= 100) clearInterval(tick);
      }, 220);
    }, 1400);
    $("#thread").scrollTo({ top: 1e6, behavior: "smooth" });
  }

  function setStage(idx) {
    $$(".pipeline .stage").forEach((s, i) => {
      s.className = "stage " + (i < idx ? "done" : i === idx ? "active" : "");
      s.querySelector(".icon, .dot")?.remove();
      s.insertAdjacentHTML("afterbegin", i < idx
        ? `<svg class="icon"><use href="#i-check"/></svg>`
        : i === idx ? `<span class="dot dot-pulse"></span>` : `<span class="dot" style="opacity:.4"></span>`);
    });
  }
})();
