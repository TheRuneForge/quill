-- A password reset must not switch off two-factor authentication: the reset page
-- promises that it stays active, and the trigger let anyone with access to the
-- mailbox bypass it.
DROP TRIGGER IF EXISTS disable_totp_after_password_reset;
