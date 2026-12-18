import { LockfileRegenerator, LockfileRegeneratorOptions } from "../../src/boundary/lockfileRules.js";

export class FakeLockfileRegenerator implements LockfileRegenerator {
  private lockfileContent: string;
  private shouldFail: boolean;
  private failMessage: string;

  constructor(
    lockfileContent = JSON.stringify({
      name: "workspace",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: { "": {} }
    }),
    shouldFail = false,
    failMessage = "npm install failed in sandbox container"
  ) {
    this.lockfileContent = lockfileContent;
    this.shouldFail = shouldFail;
    this.failMessage = failMessage;
  }

  async regenerate(_options: LockfileRegeneratorOptions): Promise<string> {
    if (this.shouldFail) {
      throw new Error(this.failMessage);
    }
    return this.lockfileContent;
  }
}
