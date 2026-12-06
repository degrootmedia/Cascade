/** Slim top-level switcher: Home (chat) ↔ Production Assistant ↔ Mograph Assistant ↔ 3D Assistant. */

export type AppView = "home" | "prod" | "mograph" | "model3d";

/** The view saved from the last run, or Chat when nothing valid is stored. */
export function storedView(raw: string | null): AppView {
  return raw === "prod" || raw === "mograph" || raw === "model3d" ? raw : "home";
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
        onClick={() => onChange("prod")}
      >
        Production Assistant
      </button>
      <button
        role="tab"
        aria-selected={value === "mograph"}
        className={"view-tab" + (value === "mograph" ? " active" : "")}
        title="Motion graphics and software demo videos"
        onClick={() => onChange("mograph")}
      >
        Mograph Assistant (beta)
      </button>
      <button
        role="tab"
        aria-selected={value === "model3d"}
        className={"view-tab" + (value === "model3d" ? " active" : "")}
        title="3D props, set pieces and product mock-ups, made with Forma"
        onClick={() => onChange("model3d")}
      >
        3D Assistant (beta)
      </button>
      {rightContent && <div className="view-tabs-right">{rightContent}</div>}
    </nav>
  );
}
