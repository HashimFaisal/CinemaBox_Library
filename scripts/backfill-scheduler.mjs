// Fair round-robin scheduler for registry backfill.
// Each type receives a turn before either type can consume the next batch.
export async function runBackfill({ modes, budget, deadline, step, now = Date.now, log = () => {} }) {
  const total = { linked: 0, none: 0, error: 0, scanned: 0, steps: 0 };
  const used = () => total.linked + total.none + total.error;

  for (const mode of modes) {
    const states = Object.fromEntries(["series", "movie"].map((type) => [type, {
      done: false, failures: 0,
    }]));

    while (used() < budget && now() < deadline && Object.values(states).some((s) => !s.done)) {
      // Alternating turns prevent a large series catalogue from starving movies.
      for (const type of ["series", "movie"]) {
        const state = states[type];
        if (state.done || used() >= budget || now() >= deadline) continue;
        const limit = Math.min(20, budget - used());
        const r = await step(type, mode, limit);
        if (!r) {
          log(`  ${type}/${mode}: unavailable, next type`);
          state.done = true;
          continue;
        }
        if (typeof r.error === "string") {
          log(`  ${type}/${mode}: ${r.error}; stopping this type`);
          state.done = true;
          continue;
        }

        total.steps++;
        total.scanned += Number(r.scanned) || 0;
        for (const key of ["linked", "none", "error"]) total[key] += Number(r[key]) || 0;
        const done = (Number(r.linked) || 0) + (Number(r.none) || 0) + (Number(r.error) || 0);
        log(`${type}/${mode} [${r.from}-${r.from + r.scanned}/${r.count}] linked ${r.linked}, none ${r.none}, error ${r.error}${r.pending ? `, pending ${r.pending}` : ""}${r.wrapped ? " (end of list)" : ""}`);
        for (const t of (r.titles || []).filter((title) => title.status === "linked")) {
          log(`    cbx_${t.id} -> ${t.imdb || "tmdb only"} (${t.why})`);
        }

        state.failures = done && r.error > done / 2 ? state.failures + 1 : 0;
        if (state.failures >= 2) {
          log(`  ${type}/${mode}: too many errors (CinemaBox or TMDB unavailable?), stopping this type`);
          state.done = true;
        } else if (
          r.wrapped ||
          (mode === "recent" && !r.pending && Number.isFinite(r.from) && Number.isFinite(r.scanned) && Number.isFinite(r.count) && r.from + r.scanned >= r.count) ||
          (mode === "home" && !r.pending && !r.collected && !r.scanned)
        ) {
          state.done = true;
        }
      }
    }
  }
  return total;
}
