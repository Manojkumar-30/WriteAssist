import { defineContentScript } from "wxt/utils/define-content-script";
import { startController } from "../src/content/controller";
import type { ContentMessage, PushMessage } from "../src/messages";

export default defineContentScript({
  // Never injected from the manifest: the service worker registers it for exactly
  // the sites the user has granted.
  registration: "runtime",
  matches: [],
  main() {
    const marker = globalThis as { __writeAssist?: () => void };
    // A reload or update leaves an orphaned copy behind: shut it down first.
    marker.__writeAssist?.();
    let stopped = false;
    const controller = startController(
      async <T>(message: ContentMessage): Promise<T> => {
        // The extension was reloaded or removed underneath this page.
        if (!chrome.runtime?.id) {
          stop();
          return new Promise<T>(() => {});
        }
        return (await chrome.runtime.sendMessage(message)) as T;
      },
      import.meta.env.MODE === "e2e",
    );
    const listener = (message: PushMessage, sender: chrome.runtime.MessageSender) => {
      if (sender.id === chrome.runtime.id) controller.push(message);
    };
    chrome.runtime.onMessage.addListener(listener);
    function stop() {
      if (stopped) return;
      stopped = true;
      controller.stop();
      chrome.runtime?.onMessage?.removeListener(listener);
    }
    marker.__writeAssist = stop;
  },
});
