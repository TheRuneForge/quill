// A random password with no look-alike characters, made in the browser so it is
// never sent anywhere until the form is posted.
(() => {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const limit = 256 - (256 % alphabet.length);
  let password = "";
  while (password.length < 24) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && password.length < 24) password += alphabet[byte % alphabet.length];
    }
  }
  document.getElementById("setup-password").value = password;
  document.getElementById("setup-shown").textContent = password;
})();
