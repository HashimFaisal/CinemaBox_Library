import { mkdir, writeFile } from "node:fs/promises";

const base = "https://pucinema.albox.co/api/v4";
const origin = new URL(base).origin;
const headers = {
  accept: "application/json",
  "accept-language": "ar",
  "user-agent": "CinemaBox-Library/0.1",
  "device-id": "cinemabox-library",
  "device-model": "Android",
  "device-os-version": "16",
  "device-store": "googleplay",
  "app-version": "4.6.12",
  "x-hide-sensitive-content": "true",
  "x-local-before": "false",
  referer: origin + "/",
  origin
};

async function get(path) {
  const response = await fetch(base + path, { headers, signal: AbortSignal.timeout(20000) });
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch (_) {}
  return { status: response.status, contentType: response.headers.get("content-type"), json, raw: json === null ? raw : null };
}

function findRows(value, depth = 0) {
  if (depth > 6 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some(x => x && typeof x === "object" && x.id != null)) return value;
    return value.flatMap(x => findRows(x, depth + 1));
  }
  if (typeof value === "object") {
    for (const key of ["results", "items", "shows", "posts", "data", "content"]) {
      if (key in value) {
        const rows = findRows(value[key], depth + 1);
        if (rows.length) return rows;
      }
    }
  }
  return [];
}

function titleOf(row) { return String(row?.title || row?.name || row?.show_title || "").trim(); }
function typeOf(row) { return String(row?.type || row?.show_type || "SERIES").toUpperCase(); }
function idOf(row) { return row?.id == null ? null : String(row.id); }
function seasonBase(title) {
  return title.toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[（(]\s*(?:الموسم\s*)?(?:الثاني|2|٢|الجزء\s*الثاني|2nd season)[^）)]*[）)]/g, "")
    .replace(/\s+(?:الموسم\s*)?(?:الثاني|2|٢|الجزء\s*الثاني|الجزء\s*2|season\s*2|s02|s2)$/i, "")
    .replace(/\s+/g, " ").trim();
}
function extractDynamic(result, source) {
  const payload = result.json;
  const info = payload?.post_info ?? payload?.data?.post_info ?? null;
  const sections = payload?.sections ?? payload?.data?.sections ?? [];
  const seasonSections = Array.isArray(sections) ? sections.filter(s =>
    String(s?.section_type || s?.sectionType || "").toUpperCase() === "LAST_SEASONS"
  ) : [];
  return {
    source,
    status: result.status,
    postInfo: info ? {
      id: info.id ?? null, title: info.title ?? null, type: info.type ?? null,
      currentSeasonId: info.current_season_id ?? null, seasonNumber: info.season_number ?? null
    } : null,
    lastSeasonsCount: seasonSections.length,
    lastSeasons: seasonSections.map(section => ({
      id: section.id ?? null, title: section.title ?? section.name ?? null,
      sectionType: section.section_type ?? section.sectionType ?? null,
      keys: Object.keys(section || {}),
      more: section.more ?? null, linker: section.linker ?? null,
      postInfo: section.postInfo ?? section.post_info ?? null,
      data: Array.isArray(section.data) ? section.data : null
    })),
    allSections: Array.isArray(sections) ? sections.map(section => ({
      title: section.title ?? section.name ?? null,
      sectionType: section.section_type ?? section.sectionType ?? null,
      keys: Object.keys(section || {}),
      more: section.more ?? null, linker: section.linker ?? null,
      postInfo: section.postInfo ?? section.post_info ?? null,
      dataCount: Array.isArray(section.data) ? section.data.length : null
    })) : [],
    payloadKeys: payload && typeof payload === "object" ? Object.keys(payload) : [],
    rawWhenNotJson: payload ? null : result.raw
  };
}

const pages = [1, 2, 5, 10];
const foreignPages = await Promise.all(pages.map(async page => ({
  page,
  ...(await get(`/categories/33/shows/more?page_size=20&page_number=${page}`))
})));
const foreignRowsByPage = foreignPages.map(p => ({
  page:p.page,status:p.status,pagination:p.json?.pagination??null,rows:findRows(p.json)
}));
const foreignCandidates = foreignRowsByPage.flatMap(p =>
  p.rows.filter(row=>row&&idOf(row)&&typeOf(row)==="SERIES").slice(0,9)
).filter((row,index,all)=>all.findIndex(other=>idOf(other)===idOf(row))===index).slice(0,36);
const foreignDynamic = await Promise.all(foreignCandidates.map(async row => {
  const result=await get("/shows/shows/dynamic/"+encodeURIComponent(idOf(row)));
  return {categoryItem:{id:row.id,title:titleOf(row),type:row.type??row.show_type??null},
    ...extractDynamic(result,"foreign-category-33")};
}));

// Scan every page of the Arabic-series category to find actual title variants.
const arabicFirstPages = await Promise.all(pages.map(async page => ({
  page,
  ...(await get(`/categories/34/shows/more?page_size=20&page_number=${page}`))
})));
const firstPageOne = arabicFirstPages.find(x=>x.page===1);
const totalPages = Number(firstPageOne?.json?.pagination?.total_pages || 1);
const knownPages = new Map(arabicFirstPages.map(p=>[p.page,p]));
const missingPages = Array.from({length:totalPages},(_,i)=>i+1).filter(page=>!knownPages.has(page));
for(let i=0;i<missingPages.length;i+=12){
  const batch=await Promise.all(missingPages.slice(i,i+12).map(async page=>({
    page,
    ...(await get(`/categories/34/shows/more?page_size=20&page_number=${page}`))
  })));
  for(const item of batch) knownPages.set(item.page,item);
}
const arabicAllPages=[...knownPages.values()].sort((x,y)=>x.page-y.page);
const arabicRows=arabicAllPages.flatMap(p=>findRows(p.json))
  .filter(row=>row&&idOf(row)&&typeOf(row)==="SERIES");
const grouped=new Map();
for(const row of arabicRows){
  const title=titleOf(row),key=seasonBase(title);
  if(!key) continue;
  if(!grouped.has(key)) grouped.set(key,[]);
  grouped.get(key).push(row);
}
const duplicateTitleGroups=[...grouped.entries()]
  .filter(([,rows])=>new Set(rows.map(titleOf)).size>1)
  .map(([baseTitle,rows])=>({baseTitle,rows:rows.map(row=>({id:row.id,title:titleOf(row),type:row.type??row.show_type??null}))}));
const explicitSecondSeason=arabicRows.filter(row=>
  /(?:الموسم\\s*(?:الثاني|2|٢)|الجزء\\s*(?:الثاني|2|٢)|\\bseason\\s*2\\b|\\bs0?2\\b|\\bs2\\b)/i.test(titleOf(row))
);
const candidateCategoryRows=[...new Map([
  ...duplicateTitleGroups.flatMap(g=>arabicRows.filter(row=>g.rows.some(x=>String(x.id)===idOf(row)))),
  ...explicitSecondSeason
].map(row=>[idOf(row),row])).values()];
const searchBases=[...new Set([
  ...duplicateTitleGroups.map(g=>g.baseTitle),
  ...explicitSecondSeason.map(row=>seasonBase(titleOf(row)))
])].filter(Boolean).slice(0,12);
const arabicCategoryIds=new Set(arabicRows.map(row=>idOf(row)));
const broadArabicSearchQueries=["الموسم الثاني","الجزء الثاني","موسم 2","مسلسل 2","الحصرم الشامي"];
const broadArabicSearch=await Promise.all(broadArabicSearchQueries.map(async query=>{
  const result=await get("/search?q="+encodeURIComponent(query));
  const rows=findRows(result.json);
  return {query,status:result.status,results:rows.map(row=>({
    id:row.id??null,title:titleOf(row),type:row.type??row.show_type??null
  }))};
}));
const broadArabicCategoryMatches=broadArabicSearch.flatMap(group=>group.results)
  .filter(row=>row.id!=null&&arabicCategoryIds.has(String(row.id)))
  .filter((row,index,all)=>all.findIndex(other=>String(other.id)===String(row.id))===index);
const searchResults=await Promise.all(searchBases.map(async title=>{
  const queries=[title,title+" 2",title+" الموسم الثاني"];
  const results=await Promise.all(queries.map(async q=>{
    const result=await get("/search?q="+encodeURIComponent(q));
    return {query:q,status:result.status,results:findRows(result.json).map(row=>({
      id:row.id??null,title:titleOf(row),type:row.type??row.show_type??null
    }))};
  }));
  return {discoveredCategoryTitle:title,queries:results};
}));
const candidateIds=new Set(candidateCategoryRows.map(idOf));
const searchCandidateRows=searchResults.flatMap(group=>group.queries.flatMap(q=>q.results))
  .filter(row=>row.id!=null&&String(row.type||"SERIES").toUpperCase()==="SERIES")
  .filter(row=>searchBases.some(title=>seasonBase(row.title)===seasonBase(title)));
const arabicCandidateRows=[...new Map([...candidateCategoryRows,...searchCandidateRows,...broadArabicCategoryMatches]
  .map(row=>[String(row.id),row])).values()];
const arabicDynamic=await Promise.all(arabicCandidateRows.map(async row=>{
  const result=await get("/shows/shows/dynamic/"+encodeURIComponent(String(row.id)));
  return {categoryItem:{id:row.id,title:titleOf(row),type:row.type??row.show_type??null},
    ...extractDynamic(result,"arabic-category-or-title-search")};
}));
const report = {
  generatedAt: new Date().toISOString(),
  base,
  foreignSample: {
    categoryId: 33, pages,
    pageSummaries: foreignRowsByPage.map(({page,status,pagination,rows}) => ({page,status,pagination,rowCount:rows.length})),
    requestedSeriesCount: foreignCandidates.length,
    results: foreignDynamic
  },
  arabicMultiSeasonSample: {
    categoryId: 34, pages,
    pageSummaries: arabicAllPages.map(p=>({page:p.page,status:p.status,pagination:p.json?.pagination??null,rowCount:findRows(p.json).length})),
    categorySeriesCount: arabicRows.length,
    duplicateTitleGroups,
    explicitSecondSeasonTitles: explicitSecondSeason.map(row => ({id:row.id,title:titleOf(row)})),
    searchResults,
    broadArabicSearch,
    broadArabicCategoryMatches,
    candidateCount: arabicCandidateRows.length,
    results: arabicDynamic
  }
};
await mkdir("artifacts", { recursive: true });
await writeFile("artifacts/cinemabox-season-list-audit.json", JSON.stringify(report, null, 2) + "\n");

console.log("FOREIGN_SEASON_AUDIT " + JSON.stringify({
  sampleCount: foreignDynamic.length,
  withLastSeasons: foreignDynamic.filter(x => x.lastSeasonsCount > 0).length,
  results: foreignDynamic.map(x => ({
    id:x.categoryItem.id,title:x.postInfo?.title || x.categoryItem.title,
    status:x.status,lastSeasonsCount:x.lastSeasonsCount,
    seasonItemCount:x.lastSeasons.reduce((n,s)=>n+(Array.isArray(s.data)?s.data.length:0),0),
    currentSeasonId:x.postInfo?.currentSeasonId
  }))
}));
console.log("ARABIC_MULTI_SEASON_AUDIT " + JSON.stringify({
  categorySeriesCount:arabicRows.length,
  duplicateTitleGroups:report.arabicMultiSeasonSample.duplicateTitleGroups,explicitSecondSeasonTitles:report.arabicMultiSeasonSample.explicitSecondSeasonTitles,broadArabicSearch:report.arabicMultiSeasonSample.broadArabicSearch,broadArabicCategoryMatches:report.arabicMultiSeasonSample.broadArabicCategoryMatches,
  searchResults,candidateCount:arabicCandidateRows.length,
  results:arabicDynamic.map(x=>({
    id:x.categoryItem.id,title:x.postInfo?.title||x.categoryItem.title,
    status:x.status,lastSeasonsCount:x.lastSeasonsCount,
    seasonItemCount:x.lastSeasons.reduce((n,s)=>n+(Array.isArray(s.data)?s.data.length:0),0),
    currentSeasonId:x.postInfo?.currentSeasonId
  }))
}));
