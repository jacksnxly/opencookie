// A stand-in for Google's gtag.js on the gtag stub page. Like the real tag, it
// reads each queued gtag call (an arguments object) in order, then each later
// push. It only records them, on globalThis.__googleTag, for the contract.
(() => {
  const layer = (globalThis.dataLayer = globalThis.dataLayer || []);
  const commands = [];
  const take = (entry) => {
    if (Object.prototype.toString.call(entry) === "[object Arguments]") {
      commands.push(Array.from(entry));
    }
  };
  layer.forEach(take);
  const push = layer.push.bind(layer);
  layer.push = (...entries) => {
    entries.forEach(take);
    return push(...entries);
  };
  globalThis.__googleTag = { commands };
})();
