import test from "node:test";
import assert from "node:assert/strict";
import { watchProviders, watchLine, localRelease, localReleaseLine, officialPages, officialLinks } from "../src/watch.js";

const details = {
  homepage: "https://www.warnerbros.com/movies/dark-knight/",
  external_ids: { imdb_id: "tt0468569", wikidata_id: "Q163872" },
  "watch/providers": {
    results: {
      US: { flatrate: [{ provider_name: "Max", display_priority: 1 }] },
      SA: {
        link: "https://www.themoviedb.org/movie/155-the-dark-knight/watch?locale=SA",
        flatrate: [{ provider_name: "Shahid VIP", display_priority: 2 }, { provider_name: "Netflix", display_priority: 1 }, { provider_name: "Netflix basic with Ads", display_priority: 3 }],
        rent: [{ provider_name: "Apple TV", display_priority: 1 }],
        buy: [{ provider_name: "Apple TV", display_priority: 1 }, { provider_name: "Google Play Movies", display_priority: 2 }],
      },
    },
  },
  release_dates: { results: [{ iso_3166_1: "AE", release_dates: [{ type: 3, release_date: "2008-07-17T00:00:00.000Z" }] }, { iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2008-07-18T00:00:00.000Z" }] }] },
};

test("where to watch in the Gulf (JustWatch data from TMDB)", () => {
  const w = watchProviders(details);
  assert.deepEqual(w, { region: "SA", stream: ["Netflix", "شاهد VIP"], free: [], rent: ["Apple TV"], buy: ["Google Play"], link: "https://www.themoviedb.org/movie/155-the-dark-knight/watch?locale=SA" });
  assert.equal(watchLine(w), "أين تشاهده في السعودية: Netflix، شاهد VIP · للإيجار: Apple TV · للشراء: Google Play (بيانات JustWatch)");
  assert.equal(watchProviders({ "watch/providers": { results: { US: {} } } }), null);
  assert.equal(watchProviders({}), null);
  const ae = watchProviders({ "watch/providers": { results: { AE: { flatrate: [{ provider_name: "OSN+" }] } } } });
  assert.equal(ae.region, "AE");
  assert.equal(watchLine(ae), "أين تشاهده في الإمارات: OSN+ (بيانات JustWatch)");
});

test("Gulf cinema release and official pages", () => {
  assert.deepEqual(localRelease(details), { region: "AE", date: "2008-07-17" });
  assert.equal(localReleaseLine(localRelease(details)), "العرض في صالات الإمارات: 2008-07-17");
  assert.equal(localRelease({}), null);
  const pages = officialPages(details);
  assert.deepEqual(pages, { homepage: "https://www.warnerbros.com/movies/dark-knight/", wikidata: "Q163872" });
  assert.equal(officialPages({ homepage: "", external_ids: { wikidata_id: "x" } }), null);
  const links = officialLinks(pages, watchProviders(details));
  assert.deepEqual(links.map((l) => l.name), ["الموقع الرسمي", "ويكيبيديا", "Wikipedia (English)", "أين تشاهده (JustWatch)"]);
  assert.equal(links[1].url, "https://www.wikidata.org/wiki/Special:GoToLinkedPage/arwiki/Q163872");
});
