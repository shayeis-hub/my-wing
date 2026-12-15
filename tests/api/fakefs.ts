/** Minimal in-memory Firestore used by tracking tests (supports what the v1 routes use). */
export function makeFs() {
  const data = new Map<string, any>();
  const stats = { reads: 0 };
  const idOf = (p: string) => p.split("/").pop()!;
  const docRef = (path: string): any => ({
    path, id: idOf(path),
    get: async () => { stats.reads += 1; return snap(path); },
    set: async (d: any, o?: any) => { data.set(path, o?.merge && data.has(path) ? { ...structuredClone(data.get(path)), ...structuredClone(d) } : structuredClone(d)); },
    update: async (d: any) => { const cur = { ...(data.get(path) ?? {}) }; for (const [k, v] of Object.entries(d)) { if (v === "DEL") delete cur[k]; else cur[k] = structuredClone(v); } data.set(path, cur); },
    delete: async () => { data.delete(path); },
  });
  const snap = (path: string): any => ({ id: idOf(path), ref: { path }, exists: data.has(path), data: () => (data.has(path) ? structuredClone(data.get(path)) : undefined), get: (f: string) => data.get(path)?.[f] });
  let auto = 0;
  const colRef = (path: string, group = false): any => {
    const state: { order: [string, "asc" | "desc"][]; wh: [string, string, any][]; after?: any[]; lim?: number } = { order: [], wh: [] };
    const q: any = {
      doc: (id?: string) => docRef(`${path}/${id ?? "auto" + ++auto}`),
      orderBy: (f: any, dir: any = "asc") => { state.order.push([typeof f === "string" ? f : "__id", dir]); return q; },
      where: (f: string, op: string, v: any) => { state.wh.push([f, op, v]); return q; },
      startAfter: (...v: any[]) => { state.after = v; return q; },
      limit: (n: number) => { state.lim = n; return q; },
      get: async () => {
        let docs = [...data.keys()].filter((k) => (group ? k.split("/").length % 2 === 0 && k.split("/").slice(-2)[0] === path : k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"))).map((k) => ({ k, d: data.get(k) }));
        for (const [f, op, v] of state.wh) docs = docs.filter(({ d }) => (op === "==" ? d[f] === v : op === ">=" ? d[f] >= v : op === "<=" ? d[f] <= v : op === "in" ? Array.isArray(v) && v.includes(d[f]) : op === "array-contains" ? Array.isArray(d[f]) && d[f].includes(v) : true));
        const val = (x: any, f: string) => (f === "__id" ? idOf(x.k) : x.d[f]);
        docs.sort((a, b) => { for (const [f, dir] of state.order) { const c = String(val(a, f)).localeCompare(String(val(b, f))); if (c) return dir === "desc" ? -c : c; } return 0; });
        if (state.after) docs = docs.filter((x) => { for (let i = 0; i < state.order.length; i++) { const [f, dir] = state.order[i]; const c = String(val(x, f)).localeCompare(String(state.after![i])); if (c) return dir === "desc" ? c < 0 : c > 0; } return false; });
        if (state.lim) docs = docs.slice(0, state.lim);
        const s = docs.map((x) => snap(x.k));
        stats.reads += Math.max(1, s.length);
        return { docs: s, size: s.length, empty: !s.length };
      },
    };
    return q;
  };
  const firestore: any = () => ({
    doc: docRef, collection: colRef, collectionGroup: (name: string) => colRef(name, true),
    getAll: async (...refs: any[]) => Promise.all(refs.map((r: any) => r.get())),
    runTransaction: async (fn: any) => fn({ get: (r: any) => r.get(), set: (r: any, d: any) => r.set(d), delete: (r: any) => r.delete() }),
  });
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { data, firestore, stats };
}
