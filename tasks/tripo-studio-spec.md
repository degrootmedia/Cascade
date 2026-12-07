Context: builds on Feature #51 (Forma 3D Assistant beta tab). Forma models well but cannot texture — it only unwraps. Tripo textures an existing GLB and also generates models. Cascade already operates OpenArt via MCP, so connecting to a remote MCP server should be fine.

Item 1: Add a Forma/Tripo toggle to the 3D Assistant tab, styled like the existing OpenArt/Higgsfield provider toggle — use the same switch component and look.
Item 2: Tripo mode — model generation plus texturing through the official Tripo Studio MCP (hosted server, OAuth sign-in to the user's Tripo Studio account, no API key, no local install). Use its text-to-3D and image-to-3D tools to generate the model and its texture tool to texture it. Jobs spend the user's Tripo Studio subscription credits, same pool as the web app.
Item 3: Forma mode — model locally in Forma as now, then texture the Forma GLB through the Tripo Studio MCP texture tool. First verify the Studio MCP can take an uploaded or imported GLB and texture it (the import step is unconfirmed from Tripo's docs). If the MCP cannot import an existing model, fall back to the Tripo Texture REST API for this step only and report that the fallback was used.
Item 4: Confirm Cascade connects to Tripo's hosted MCP server (msapi.tripo3d.ai/mcp) with OAuth sign-in. Cascade already operates OpenArt via MCP, so this should work — confirm it and report the result.
Item 5: Textured models land in the project assets and are usable in Mograph Assistant's three.js path — the textured GLB from either mode can be loaded as a scene object in Mograph.
Item 6: Agent experience — the user just describes what they want in chat. The agent follows the toggle, handles modeling and texturing, and returns a preview plus the textured GLB. No manual steps, no leaving Cascade.
Item 7: Install bar — no new local installs for the team. The only setup is signing into Tripo (OAuth), same shape as the Higgsfield sign-in. Assume each team member signs in with their own Tripo account and credits unless Chuck says otherwise, and report that assumption.
Item 8: Report how the Tripo credit spend is surfaced to the user, if at all (for example whether it appears in the existing per-turn cost readout).

Billing note: the Tripo Studio MCP spends Studio subscription credits. The REST API fallback bills a separate pay-as-you-go balance ($0.10 per standard texture) and does NOT draw on plan credits — if the fallback is used, flag that billing changes.

Acceptance checks: The Forma/Tripo toggle switches modes and looks like the OpenArt/Higgsfield toggle. Tripo mode generates a textured model from a text prompt. Forma mode models in Forma and returns a textured GLB. No local installs beyond Cascade itself. The textured GLB loads in Mograph Assistant's three.js path. No console errors.

Report: MCP connection result, whether the import step worked via MCP or needed the REST fallback, the Studio credit cost per texture from a test run, and the team account assumption.
