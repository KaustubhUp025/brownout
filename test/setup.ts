// Runs before every test file. No test may reach the paid model, so a key set on this machine is removed;
// a test that needs a key sets a dummy itself.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_ENV } from "../src/config.js";
import { MODEL_KEY_ENV } from "../src/config/model.js";

delete process.env[MODEL_KEY_ENV];

// The tests use their own target list, whatever `brownout.config.json` holds. The path is absolute, so the
// child processes the tests start inherit it and read the same file from any working directory.
process.env[CONFIG_ENV] = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "targets.config.json");
