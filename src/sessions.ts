// one json per session
export interface Message {
  question: string;
  answer: string;
  thinking?: string;
  attachments?: string[];
  done: boolean; // false = interrupted or running
}

export interface Session {
  id: string;
  title: string;
  titleFixed?: boolean; // don't auto-rename
  createdAt: number;
  updatedAt: number;
  claudeSessionId?: string;
  folder?: string;
  draftPath?: string;
  savedPath?: string;
  noted: number; // messages already in the draft/note
  messages: Message[];
}

export interface Files {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  list(path: string): Promise<{ files: string[] }>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export class SessionStore {
  private all = new Map<string, Session>();

  private files: Files;
  private dir: string;

  constructor(files: Files, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  async load() {
    if (!(await this.files.exists(this.dir))) await this.files.mkdir(this.dir);
    for (const path of (await this.files.list(this.dir)).files) {
      if (!path.endsWith(".json")) continue;
      try {
        const session = JSON.parse(await this.files.read(path)) as Session;
        if (session.id && Array.isArray(session.messages)) this.all.set(session.id, session);
      } catch {
        console.warn(`study-with-claude: cannot read ${path}`);
      }
    }
  }

  create(title: string): Session {
    const now = Date.now();
    const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    // not listed until saved
    return { id, title, createdAt: now, updatedAt: now, noted: 0, messages: [] };
  }

  get(id: string | undefined) {
    return id ? this.all.get(id) : undefined;
  }

  list(query = ""): Session[] {
    const q = query.trim().toLowerCase();
    return [...this.all.values()]
      .filter((s) => !q || s.title.toLowerCase().includes(q) || s.messages.some((m) => m.question.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async save(session: Session, touch = true) {
    if (touch) session.updatedAt = Date.now();
    this.all.set(session.id, session);
    await this.files.write(this.path(session.id), JSON.stringify(session));
  }

  async remove(id: string) {
    this.all.delete(id);
    if (await this.files.exists(this.path(id))) await this.files.remove(this.path(id));
  }

  // follow renames
  async renamed(from: string, to: string) {
    const moved = (path?: string) =>
      path === from || path?.startsWith(`${from}/`) ? to + path!.slice(from.length) : path;
    for (const session of this.all.values()) {
      const draftPath = moved(session.draftPath);
      const savedPath = moved(session.savedPath);
      let attached = false;
      for (const message of session.messages) {
        message.attachments = message.attachments?.map((path) => {
          const next = moved(path)!;
          attached ||= next !== path;
          return next;
        });
      }
      if (!attached && draftPath === session.draftPath && savedPath === session.savedPath) continue;
      Object.assign(session, { draftPath, savedPath });
      await this.save(session, false);
    }
  }

  private path(id: string) {
    return `${this.dir}/${id}.json`;
  }
}
