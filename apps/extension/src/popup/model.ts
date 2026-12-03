/** What the popup says, derived from the status result. */
import type { StatusReply } from "@writeassist/contracts";
import type { Result } from "../messages";

export interface Summary {
  assistant: "Active" | "Paused" | "Unavailable";
  desktop: string;
  engine: string;
  /** What the user can do when something is wrong. */
  help?: string;
  canLaunch: boolean;
}

export function summarise(status: Result<StatusReply>): Summary {
  if (status.ok) {
    const { paused, grammarReady, detail } = status.value;
    return {
      assistant: paused ? "Paused" : grammarReady ? "Active" : "Unavailable",
      desktop: "Connected",
      engine: grammarReady ? "Ready" : "Not ready",
      help: grammarReady ? undefined : detail,
      canLaunch: false,
    };
  }
  const missing = status.code === "hostMissing";
  return {
    assistant: "Unavailable",
    desktop: missing ? "Not set up" : "Not connected",
    engine: "Unknown",
    help: missing
      ? "The browser cannot find the WriteAssist native host. Run the registration script from the install guide, then reopen this popup."
      : status.message,
    canLaunch: status.code === "desktopUnavailable",
  };
}
