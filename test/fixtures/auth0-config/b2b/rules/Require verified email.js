globalThis.exportedCodeRan = true;
function requireVerifiedEmail(user, context, callback) {
  if (!user.email_verified) return callback(new UnauthorizedError("SENTINEL verify first"));
  return callback(null, user, context);
}
