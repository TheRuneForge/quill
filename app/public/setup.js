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
    if (!response.ok) throw new Error(data.error || `Fel ${response.status}`);
    return data;
  }

  function render(status) {
    $("#setup-intro").textContent = status.hasAdmin
      ? "Du kör guiden igen. Det som redan finns ändras bara om du sparar."
      : "Det finns ännu ingen administratör. Skapa den första och ställ in e-posten.";
    show("#step-admin", !status.hasAdmin);
    if (status.accessEmail && !$("#admin-email").value) $("#admin-email").value = status.accessEmail;
    show("#step-host", true);
    show("#step-mail", status.hasAdmin);
    show("#step-done", status.hasAdmin);
    const same = status.host.configured === status.host.current;
    $("#host-text").textContent = same
      ? `Appen är byggd för ${status.host.configured} och nås på samma adress.`
      : `Appen är byggd för ${status.host.configured}, men du når den på ${status.host.current}. Länkar i mejl använder ${status.host.configured}. Ändra PUBLIC_HOST i bygget om det är fel.`;
    $("#mail-state").textContent = status.buildMail
      ? "E-post är redan inställd i bygget."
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

  refresh();
})();
