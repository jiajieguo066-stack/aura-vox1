// Page timers slow to one per second in background tabs; worker timers do not.
setInterval(() => postMessage(0), 20);
