# Quill

A web tool for writing letters to politicians, agencies and newsrooms from your own e-mail account. Letters go out through SMTP or Microsoft Graph. Resend can be used for verification and password emails. Mail-account credentials are encrypted; recipient names and addresses are stored as ordinary D1 values and are not application-encrypted.

The app is a Cloudflare Worker (in `app/`) with D1, KV, R2, queues and Durable Objects. All settings are `__NAME__` placeholders, so nothing specific to an environment is committed: your own values stay in a file git ignores or in Cloudflare build variables. `kontakter/` holds Python tools that maintain the contact registry.
