import fs from "node:fs";
import path from "node:path";

export interface CheckpointSaverOptions {
  stateDir?: string;
}

export class CheckpointStore {
  private stateDir: string;

  constructor(options?: CheckpointSaverOptions) {
    this.stateDir = options?.stateDir ?? ".brownout-state";
  }

  public getDir(): string {
    return this.stateDir;
  }

  public save(key: string, value: unknown): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    const filePath = path.join(this.stateDir, `${key}.json`);
    const tmpPath = path.join(this.stateDir, `${key}.${Date.now()}.${Math.random().toString(36).substring(2, 8)}.tmp`);

    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  public load<T = any>(key: string): T | null {
    const filePath = path.join(this.stateDir, `${key}.json`);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const data = fs.readFileSync(filePath, "utf8");
    return JSON.parse(data) as T;
  }

  public list(): string[] {
    if (!fs.existsSync(this.stateDir)) {
      return [];
    }
    const files = fs.readdirSync(this.stateDir);
    return files
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5));
  }
}

export function omegaCheckpointSaver(store: CheckpointStore, key: string) {
  return (event: any) => {
    if (event?.kind === "workflow.checkpointed") {
      store.save(key, {
        workflowRunId: event.workflowRunId,
        checkpoint: event.checkpoint
      });
    }
  };
}
