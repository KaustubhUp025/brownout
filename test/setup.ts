// Runs before every test file. No test may reach the paid model, so a key set on this machine is removed;
// a test that needs a key sets a dummy itself.
import { MODEL_KEY_ENV } from "../src/config/model.js";

delete process.env[MODEL_KEY_ENV];
