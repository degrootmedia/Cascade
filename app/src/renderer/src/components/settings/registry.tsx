/**
 * The Settings registry: the single source of truth for the rail, for search,
 * and for the `SettingsView` key coverage test. Every section is presentation
 * only — persistence still flows through `main/settings.ts`'s existing IPC
 * methods, and no stored key is renamed, dropped, or re-nested here.
 */
import type { SettingsCategory, SettingsSection } from "./types.js";
import { AppearanceSection, resetAppearance } from "./sections/AppearanceSection.js";
import { WorkspaceSection, resetWorkspace } from "./sections/WorkspaceSection.js";
import { MediaStorageSection } from "./sections/MediaStorageSection.js";
import { ProvidersSection, resetProviders } from "./sections/ProvidersSection.js";
import { ModelsSection } from "./sections/ModelsSection.js";
import { AccountsSection } from "./sections/AccountsSection.js";
import { ModelExposureSection } from "./sections/ModelExposureSection.js";
import { CliToolsSection } from "./sections/CliToolsSection.js";
import { AudioEditorSection, resetAudioEditor } from "./sections/AudioEditorSection.js";
import { ExternalEditorSection, resetExternalEditor } from "./sections/ExternalEditorSection.js";
import { McpServersSection } from "./sections/McpServersSection.js";
import { VoiceSection, resetVoice } from "./sections/VoiceSection.js";
import { AgentSection, resetAgent } from "./sections/AgentSection.js";
import { PromptsSection } from "./sections/PromptsSection.js";
import { DataSection } from "./sections/DataSection.js";
import { DeveloperSection } from "./sections/DeveloperSection.js";
import { DiagnosticsSection } from "./sections/DiagnosticsSection.js";

export function buildSettingsRegistry(): SettingsCategory[] {
  return [
    {
      id: "general",
      title: "General",
      sections: [
        {
          id: "appearance",
          title: "Appearance",
          category: "general",
          description: "Theme, color, and look.",
          keywords: ["accent", "color", "colour", "theme", "dark", "light", "graphite", "icon", "icons", "minimal", "colorful", "highlight", "appearance"],
          owns: ["accent", "theme", "iconSet"],
          render: () => <AppearanceSection />,
          onReset: resetAppearance,
        },
        {
          id: "workspace",
          title: "Workspace",
          category: "general",
          description: "Default folders, personas, and skills.",
          keywords: ["workspace", "folder", "directory", "chat", "personas", "skills", "default", "path", "production"],
          owns: ["workspace", "followProduction"],
          render: () => <WorkspaceSection />,
          onReset: resetWorkspace,
        },
        {
          id: "media-storage",
          title: "Media & Storage",
          category: "general",
          description: "Generation vendor and on-disk cache.",
          keywords: ["media", "provider", "vendor", "transport", "mcp", "cli", "thumbnails", "cache", "storage", "openart", "higgsfield", "generation", "music", "no music", "audio", "diegetic", "video prompt", "score", "soundtrack"],
          owns: [],
          render: () => <MediaStorageSection />,
        },
      ],
    },
    {
      id: "models",
      title: "Models & Providers",
      sections: [
        {
          id: "providers",
          title: "Providers",
          category: "models",
          description: "LLM vendor, API keys, and connection tests.",
          keywords: ["provider", "api key", "apikey", "key", "secret", "token", "endpoint", "connection", "llm", "gab", "openai", "cheaper inference", "anthropic", "claude", "console", "credits", "test"],
          owns: ["provider", "hasApiKey", "apiKeyHint"],
          render: () => <ProvidersSection />,
          onReset: resetProviders,
        },
        {
          id: "accounts",
          title: "Accounts",
          category: "models",
          description: "Sign in and out of Higgsfield, OpenArt and Tripo.",
          keywords: ["account", "accounts", "sign in", "sign out", "log in", "log out", "login", "logout", "signin", "signout", "oauth", "switch account", "higgsfield", "openart", "tripo", "credits", "browser"],
          owns: [],
          render: () => <AccountsSection />,
        },
        {
          id: "models",
          title: "Default Models",
          category: "models",
          description: "The chat model, and the image and video model each generator starts on.",
          keywords: ["model", "models", "default", "default models", "llm", "default llm", "language model", "chat", "pipeline", "cost", "cheapest", "image", "video", "starting model", "seedance", "storyboard", "node", "edit", "upscale", "reference", "character", "in-betweener", "tween", "team"],
          owns: ["model"],
          render: () => <ModelsSection />,
        },
        {
          id: "model-exposure",
          title: "Model Exposure",
          category: "models",
          description: "Which models and parameters show in generators.",
          keywords: ["model", "exposure", "hidden", "hide", "parameters", "advanced", "surfaces", "customizer", "dropdown"],
          owns: [],
          render: () => <ModelExposureSection />,
        },
      ],
    },
    {
      id: "tools",
      title: "Tools & Integrations",
      sections: [
        {
          id: "cli-tools",
          title: "CLI Tools",
          category: "tools",
          description: "Local CLI binary paths and status.",
          keywords: ["cli", "binary", "path", "higgsfield", "openart", "command", "terminal", "tools", "login"],
          owns: [],
          render: () => <CliToolsSection />,
        },
        {
          id: "external-editor",
          title: "External Editor",
          category: "tools",
          description: "App opened by “Edit externally”.",
          keywords: ["external", "editor", "photoshop", "affinity", "edit", "image", "app", "exe"],
          owns: ["externalEditor"],
          render: () => <ExternalEditorSection />,
          onReset: resetExternalEditor,
        },
        {
          id: "audio-editor",
          title: "Audio Editor",
          category: "tools",
          description: "App opened by Edit Audio.",
          keywords: ["audio", "editor", "audacity", "sound", "edit", "reaper", "wav", "mp3"],
          owns: ["audioEditor"],
          render: () => <AudioEditorSection />,
          onReset: resetAudioEditor,
        },
        {
          id: "mcp",
          title: "MCP Servers",
          category: "tools",
          description: "Connect Model Context Protocol tool servers.",
          keywords: ["mcp", "server", "servers", "tools", "model context protocol", "connect", "on demand", "mograph", "blender", "3d", "forma"],
          owns: [],
          render: () => <McpServersSection />,
        },
        {
          id: "voice",
          title: "Voice",
          category: "tools",
          description: "Local Whisper speech-to-text for the chat composer.",
          keywords: ["voice", "dictation", "microphone", "mic", "speech", "whisper", "transcribe", "speech to text", "stt"],
          owns: [],
          render: () => <VoiceSection />,
          onReset: resetVoice,
        },
      ],
    },
    {
      id: "advanced",
      title: "Advanced",
      sections: [
        {
          id: "agent",
          title: "Agent",
          category: "advanced",
          description: "Autonomous mode and the per-message turn cap.",
          keywords: ["agent", "autonomous", "auto", "approval", "permission", "iterations", "turns", "cap", "limit", "long task", "runaway"],
          owns: [],
          render: () => <AgentSection />,
          onReset: resetAgent,
        },
        {
          id: "prompts",
          title: "Prompts",
          category: "advanced",
          description: "Editable creative prompt templates.",
          keywords: ["prompt", "prompts", "template", "templates", "wording", "camera grid", "video", "edit", "character sheet", "style frame", "look"],
          owns: [],
          render: () => <PromptsSection />,
        },
        {
          id: "data",
          title: "Data & Folders",
          category: "advanced",
          description: "On-disk folders and files.",
          keywords: ["data", "folder", "file", "logs", "skills", "user data", "submission", "open"],
          owns: [],
          render: () => <DataSection />,
        },
        {
          id: "developer",
          title: "Developer",
          category: "advanced",
          description: "Dev Mode, dry runs, and model customization.",
          keywords: ["developer", "dev mode", "dry run", "logging", "submission", "customizer", "debug"],
          owns: [],
          render: () => <DeveloperSection />,
        },
        {
          id: "diagnostics",
          title: "Diagnostics",
          category: "advanced",
          description: "Versions and environment info.",
          keywords: ["diagnostics", "version", "about", "environment", "electron", "chrome", "copy", "support", "report"],
          owns: [],
          render: () => <DiagnosticsSection />,
        },
      ],
    },
  ];
}

/** Flatten all sections in rail order. */
export function allSections(registry: SettingsCategory[]): SettingsSection[] {
  return registry.flatMap((c) => c.sections);
}

/** The section with `id`, if any. */
export function findSection(registry: SettingsCategory[], id: string): SettingsSection | undefined {
  return allSections(registry).find((s) => s.id === id);
}

/** The id of the first section in the rail (used as the default pane). */
export function firstSectionId(registry: SettingsCategory[]): string {
  return allSections(registry)[0]?.id ?? "";
}
