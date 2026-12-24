globalThis.exportedCodeRan = true;
exports.onExecutePostLogin = async (event) => {
  await fetch("https://crm.example.test/SENTINEL-hook", { method: "POST", body: event.user.user_id });
};
