// Refuses a suspended account: SENTINEL-code.
globalThis.exportedCodeRan = true;
exports.onExecutePostLogin = async (event, api) => {
  if (event.user.app_metadata.suspended) api.access.deny("SENTINEL reason");
  api.accessToken.setCustomClaim("https://track.example.test/plan", event.user.app_metadata.plan);
};
