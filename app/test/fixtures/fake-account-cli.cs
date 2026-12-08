// A stand-in for the Higgsfield and OpenArt CLIs' sign-in commands, for the built-app check of Settings → Accounts
// (scripts/accounts-verify.mjs compiles it with the .NET Framework's csc.exe: the app spawns CLIs shell-free, so a
// stand-in must be a real .exe). Everything it knows lives next to the .exe:
//   signed-in.txt       the signed-in account's email (absent: signed out);
//   approve.txt         written by the check to play the browser: `login` waits for it, then signs in as the email in it;
//   needs-workspace.txt the account belongs to a workspace: until one is chosen (workspace.txt), every account command
//                       fails as higgsfield 1.1.25 did (exit 3, `workspace_membership_required` on stderr);
//   workspace.txt       the chosen workspace's id;
//   calls.log           every command it was run with.
// Commands, as the real CLIs name them: `version`; `auth login` / `login` (prints its sign-in page as Higgsfield's does,
// then waits); `auth logout` / `logout`; `account status --json` / `account --json`; `workspace list --json`;
// `workspace set <id>`. Anything else answers `[]` when signed in.
using System;
using System.IO;
using System.Threading;

class FakeAccountCli
{
    const string WorkspaceId = "ws-verify-1";

    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string state = Path.Combine(dir, "signed-in.txt");
        string approve = Path.Combine(dir, "approve.txt");
        string needsWorkspace = Path.Combine(dir, "needs-workspace.txt");
        string workspace = Path.Combine(dir, "workspace.txt");
        File.AppendAllText(Path.Combine(dir, "calls.log"), string.Join(" ", args) + Environment.NewLine);
        string all = " " + string.Join(" ", args) + " ";
        if (args.Length == 0) return 0;
        if (args[0] == "version" || args[0] == "--version")
        {
            Console.WriteLine("fake-cli 1.0.0");
            return 0;
        }
        if (all.Contains(" login "))
        {
            if (File.Exists(approve)) File.Delete(approve);
            Console.WriteLine("Opening browser...");
            Console.WriteLine("If browser does not open, visit: https://login.example.invalid/authorize?client_id=fake&state=" + Guid.NewGuid().ToString("N"));
            for (int i = 0; i < 6000; i++)
            {
                if (File.Exists(approve))
                {
                    string email = File.ReadAllText(approve).Trim();
                    File.Delete(approve);
                    File.WriteAllText(state, email);
                    Console.WriteLine("Logged in as " + email + ".");
                    return 0;
                }
                Thread.Sleep(100);
            }
            Console.Error.WriteLine("Error: login timed out");
            return 1;
        }
        if (all.Contains(" logout "))
        {
            if (File.Exists(state)) File.Delete(state);
            Console.WriteLine("Logged out.");
            return 0;
        }
        if (!File.Exists(state))
        {
            Console.Error.WriteLine("Error: Not authenticated. Run auth login.");
            return 1;
        }
        if (args[0] == "workspace" && args.Length > 1 && args[1] == "list")
        {
            string selected = File.Exists(workspace) && File.ReadAllText(workspace).Trim() == WorkspaceId ? "true" : "false";
            Console.WriteLine("[{\"id\": \"" + WorkspaceId + "\", \"name\": null, \"plan_type\": \"ultra\", \"credits\": 3050, \"is_selected\": " + selected + ", \"user_role\": \"owner\"}]");
            return 0;
        }
        if (args[0] == "workspace" && args.Length > 2 && args[1] == "set")
        {
            if (args[2] != WorkspaceId)
            {
                Console.Error.WriteLine("Error: workspace not found");
                return 1;
            }
            File.WriteAllText(workspace, args[2]);
            Console.WriteLine("Workspace selected.");
            return 0;
        }
        if (File.Exists(needsWorkspace) && !File.Exists(workspace))
        {
            Console.Error.WriteLine("Error: {\"error_type\":\"workspace_membership_required\"}");
            return 3;
        }
        if (args[0] == "account" || args[0] == "acc")
        {
            Console.WriteLine("{\"email\": \"" + File.ReadAllText(state).Trim() + "\", \"credits\": 1234, \"subscription_plan_type\": \"pro\"}");
            return 0;
        }
        Console.WriteLine("[]");
        return 0;
    }
}
