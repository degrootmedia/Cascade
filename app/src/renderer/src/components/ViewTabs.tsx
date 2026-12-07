/** Slim top-level switcher: Home (chat) ↔ Production Assistant. Mograph Suite and 3D Suite live inside the
 *  Production Assistant (its tools, next to Image Suite). */

export type AppView = "home" | "prod";

/** The view saved from the last run, or Chat when nothing valid is stored. The Mograph and 3D tabs of before open
 *  the Production Assistant, where their suites now are. */
export function storedView(raw: string | null): AppView {
  return raw === "prod" || raw === "mograph" || raw === "model3d" ? "prod" : "home";
}

import type { ReactNode } from "react";
import { chatAttentionTitle, type ChatAttention } from "./chat-attention.js";

export function ViewTabs({ value, onChange, rightContent, chatAttention = null }: { value: AppView; onChange: (v: AppView) => void; rightContent?: ReactNode; /** Feature #29: glow the Chat tab while the agent waits for the user. */ chatAttention?: ChatAttention }) {
  return (
    <nav className="view-tabs" role="tablist" data-view={value}>
      <button
        role="tab"
        aria-selected={value === "home"}
        className={"view-tab" + (value === "home" ? " active" : "") + (chatAttention ? ` attention attention-${chatAttention}` : "")}
        title={chatAttentionTitle(chatAttention)}
        onClick={() => onChange("home")}
      >
        Chat
      </button>
      <button
        role="tab"
        aria-selected={value === "prod"}
        className={"view-tab" + (value === "prod" ? " active" : "")}
        title="Productions: script, design, storyboard, animatic and assembly, with the Image, Mograph and 3D suites"
        onClick={() => onChange("prod")}
      >
        Production Assistant
      </button>
      {rightContent && <div className="view-tabs-right">{rightContent}</div>}
    </nav>
  );
}
