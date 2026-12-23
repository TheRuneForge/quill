(() => {
  const $ = (selector) => document.querySelector(selector);
  const show = (selector, visible) => ($(selector).hidden = !visible);

  function message(text, kind) {
    const host = $("#setup-msg");
    host.textContent = "";
    if (!text) return;
    const box = document.createElement("div");
    box.className = `notice notice--${kind || "error"}`;
    box.textContent = text;
    host.append(box);
  }

  async function call(path, body) {
    const response = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (data.code === "FRESH_AUTH_REQUIRED") show("#step-reauth", true);
      throw new Error(data.error || `Fel ${response.status}`);
    }
    return data;
  }

  function renderFirstAdmin(status) {
    $("#setup-intro").textContent = "Det finns ännu ingen administratör. Skapa den första.";
    $("#code-help").textContent = status.codeConfigured
      ? "Koden är värdet på SETUP_CODE. I Docker står den i loggen: docker compose logs"
      : "Koden saknas eller är kortare än 16 tecken. Hos Cloudflare: lägg in hemligheten SETUP_CODE under Workerns Settings → Variables and Secrets. I Docker: ta bort SETUP_CODE eller gör den längre och starta om. Ladda sedan om sidan.";
    show("#step-admin", true);
    show("#admin-form", status.codeConfigured);
  }

  function appState(status) {
    const parts = [
      `Spamskydd: ${status.turnstile ? "inställt" : "inte inställt, så nya konton kan inte skapas i Cloudflare"}`,
      `Google: ${status.google ? "inställt" : "av"}`,
      `Microsoft: ${status.microsoft ? "inställt" : "av"}`,
    ];
    const locked = Object.entries(status.fromEnv).filter(([, set]) => set).map(([name]) => name);
    if (locked.length) parts.push(`Styrs av miljövariabler och kan inte ändras här: ${locked.join(", ")}`);
    return `${parts.join(". ")}.`;
  }

  function render(status) {
    if (!status.hasAdmin) {
      renderFirstAdmin(status);
      return;
    }
    $("#setup-intro").textContent = "Det som redan finns ändras bara om du sparar.";
    show("#step-admin", false);
    show("#step-app", true);
    show("#step-mail", true);
    show("#step-done", true);
    $("#app-host").placeholder = status.publicHost || status.currentHost;
    $("#app-state").textContent = appState(status);
    $("#mail-state").textContent = status.fromEnv.mail
      ? "E-post är redan inställd i miljön."
      : status.mail
        ? `Sparad: ${status.mail.kind === "resend" ? "Resend" : "SMTP"} från ${status.mail.from}.`
        : "Ingen e-post är inställd än.";
    if (!status.mailKeyPresent)
      message("MAIL_CRED_KEY saknas. Starta ett nytt bygge så skapas den, och ladda om sidan.", "warning");
  }

  async function refresh() {
    try {
      render(await call("/api/setup/status"));
    } catch (error) {
      $("#setup-intro").textContent = "";
      message(error.message);
    }
  }

  $("#mail-kind").onchange = (event) => {
    const resend = event.target.value === "resend";
    show("#smtp-fields", !resend);
    show("#resend-fields", resend);
  };

  $("#admin-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await call("/api/setup/admin", Object.fromEntries(new FormData(event.currentTarget)));
      message("Administratören är skapad och du är inloggad.", "success");
      await refresh();
    } catch (error) {
      message(error.message);
    }
  };

  $("#mail-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await call("/api/setup/mail", Object.fromEntries(new FormData(event.currentTarget)));
      message("E-postinställningarna är sparade.", "success");
      await refresh();
    } catch (error) {
      message(error.message);
    }
  };

  $("#reauth-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await call("/api/reauth", Object.fromEntries(new FormData(form)));
      form.reset();
      show("#step-reauth", false);
      message("Bekräftat. Spara igen.", "success");
    } catch (error) {
      message(error.message);
    }
  };

  $("#app-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await call("/api/setup/settings", Object.fromEntries(new FormData(form)));
      form.reset();
      message("Inställningarna är sparade.", "success");
      await refresh();
    } catch (error) {
      message(error.message);
    }
  };

  refresh();
})();
