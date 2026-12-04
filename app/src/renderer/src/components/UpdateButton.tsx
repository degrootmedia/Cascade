import { useEffect, useState } from "react";
import { confirmDestructive } from "./ConfirmDialog.js";

/** "Restart to update" in the top bar, once a newer Cascade has been downloaded. */
export function UpdateButton() {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window.cascade.onUpdateReady !== "function") return;
    void window.cascade.getReadyUpdate().then((v) => v && setVersion(v)).catch(() => {});
    return window.cascade.onUpdateReady(setVersion);
  }, []);

  if (!version) return null;

  async function restart() {
    while (!(await window.cascade.restartToUpdate())) {
      const again = await confirmDestructive({
        title: "Cascade is still working",
        body: "A chat or a generation is running, and restarting would stop it. You can also leave it: Cascade updates by itself the next time you close it.",
        confirmLabel: "Try again",
        cancelLabel: "Later",
        danger: false,
      });
      if (!again) return;
    }
  }

  return (
    <button className="update-ready" title={`Cascade ${version} is ready`} onClick={() => void restart()}>
      Restart to update
    </button>
  );
}
