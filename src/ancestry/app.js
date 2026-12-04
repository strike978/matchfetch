(function () {
  var REGIONS_SWITCH_TIME = Date.parse('2026-10-08T15:30:00Z') // Oct 8, 2026 11:30 AM ET

  var s = {
    regionMap: null,
    journeyNameMap: null,
    tests: [],
    selectedGuid: '',
    matchListData: null,
    profileData: {},
    batchEthnicityData: {},
    batchCommunitiesData: {},
    sessionMatches: null,
filters: { name: '', cmMin: null, cmMax: null, journeys: [{ journey: '', subjourney: '' }], journeyOnly: false, subjourneyOnly: false, regions: [{ region: '', pctMin: null, pctMax: null }], group: '', starredOnly: false, hideLimited: false, side: '' },
    journeySearch: '',
    subjourneySearch: '',
    regionSearch: '',
    currentPage: 1,
    pageSize: 20,
    hideNames: false,
    hideRanges: true,
    showFilterBody: false,
    fetchMsg: '',
    fetchPct: '',
    fetchProgress: 0,
    isFetching: false,
    mode: 'all',
    matchCount: null,
    fetchStateBadge: '',
    ethnicityVersion: Date.now() >= REGIONS_SWITCH_TIME ? '2026' : '2025',
    bannerDismissed: false,
    showFetchOptions: false,
    fetchComplete: false,
    profileLoading: false,
    sortBy: 'cm',
    buttonLabel: null,
    modal: null,
    cmRangeMin: '',
    cmRangeMax: '',
    desiredCount: '100',
    statusMsg: '',
    testsLoading: true,
    canEdit: null,
    customTags: null,
    regionsVersion: null,
    paternalCluster: '',
    showMap: false,
    showEthnicGroups: false,
    mapSingleOnly: true,
    mapSelection: null,
  }

  function setState(o) { Object.assign(s, o); m.redraw() }

  var _sortCache = { key: '', baseKey: '', list: null, length: 0, sorted: [] }
  var _filterCache = { key: '', sorted: null, filtered: [] }
  var _dataVersion = 0
  var _dataChangeTimer = null

  // Fetches update matches in many small chunks. Bumping the data version on
  // every chunk forces the whole 200k+ list to be re-sorted each time, so
  // coalesce those bumps. `immediate` is used when data is removed and the UI
  // must not keep showing stale matches.
  function bumpDataVersion(immediate) {
    if (immediate) {
      if (_dataChangeTimer) { clearTimeout(_dataChangeTimer); _dataChangeTimer = null }
      _dataVersion++
      return
    }
    if (_dataChangeTimer) return
    // While a fetch streams matches in, the list and filter options are
    // refreshed once when it finishes instead of on every chunk.
    if (s.isFetching) return
    _dataChangeTimer = setTimeout(function () {
      _dataChangeTimer = null
      _dataVersion++
      m.redraw()
    }, 300)
  }

  function friendlyError(msg) {
    if (/Status 30[137]/.test(msg)) return 'Make sure you are logged into Ancestry.com and keep a tab open at https://www.ancestry.com/dna/matches/list, then refresh MatchFetch.'
    if (/Status 40[13]/.test(msg)) return 'Access denied. Make sure you are logged into Ancestry.com, then refresh MatchFetch.'
    if (/Status 403/.test(msg)) return 'Access denied. You may not have permission to view this data.'
    if (/Status 404/.test(msg)) return 'Data not found. The test or match may no longer be available.'
    if (/Status 429/.test(msg)) return 'Too many requests. Please wait a moment and try again.'
    if (/Status 5\d\d/.test(msg)) return 'Ancestry server error. Please try again later.'
    if (/Fetch failed/.test(msg)) return 'Could not reach Ancestry. Check your internet connection.'
    return msg
  }

  function linkify(msg) {
    return String(msg).split(/(https?:\/\/[^\s,]+)/g).map(function (part) {
      if (!/^https?:\/\//.test(part)) return part
      return m('a', { href: part, target: '_blank', rel: 'noopener noreferrer', style: { color: '#60a5fa' } }, part)
    })
  }

  // Status/error message with an icon and clickable URLs.
  function renderMsg(msg) {
    if (!msg) return msg
    var text = String(msg)
    var error = /logged in|access denied|error|could not|failed|not found|permission|too many|server error|incomplete|enter min/i.test(text)
    var success = !error && /added|no new|fetched|complete|restored|saved/i.test(text)
    var color = error ? '#f87171' : success ? '#4ade80' : '#60a5fa'
    var icon = error
      ? '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>'
      : success
        ? '<circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.5 2.5L16 9"/>'
        : '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'
    return m('span', { style: { display: 'inline-flex', alignItems: 'flex-start', gap: '8px' } }, [
      m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px">' + icon + '</svg>'),
      m('span', linkify(msg))
    ])
  }

  function titleize(str) {
    if (!str) return ''
    return str.replace(/_/g, ' ').replace(/\w\S*/g, function (txt) { return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase() })
  }

  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms) }) }

  function currentTestName() {
    for (var i = 0; i < s.tests.length; i++) {
      var t = s.tests[i]
      var guid = t.testGuid || t.testId || t.guid || t.id || ''
      if (guid === s.selectedGuid) return t.subjectName || t.displayName || t.name || ''
    }
    return ''
  }

  function chunkArray(arr, size) { var c = []; for (var i = 0; i < arr.length; i += size) c.push(arr.slice(i, i + size)); return c }

  // Build (and cache) a sampleId -> match lookup for a match list. Fetching
  // updates matches in small chunks but used to rescan the whole 200k+ list
  // for every chunk just to find the handful of rows being processed.
  var _matchIndexCache = { list: null, length: -1, map: null }
  function matchIndexFor(list) {
    if (!list) return {}
    if (_matchIndexCache.list === list) {
      if (_matchIndexCache.length === list.length) return _matchIndexCache.map
      if (_matchIndexCache.map && list.length > _matchIndexCache.length) {
        for (var i = _matchIndexCache.length; i < list.length; i++) {
          var added = list[i]
          if (added && added.sampleId) _matchIndexCache.map[added.sampleId] = added
        }
        _matchIndexCache.length = list.length
        return _matchIndexCache.map
      }
    }
    var map = {}
    for (var i = 0; i < list.length; i++) {
      var m = list[i]
      if (m && m.sampleId) map[m.sampleId] = m
    }
    _matchIndexCache.list = list
    _matchIndexCache.length = list.length
    _matchIndexCache.map = map
    return map
  }

  function regionsFileName() {
    var y = s.ethnicityVersion || '2025'
    return 'regions_' + y + '.json'
  }

  async function loadRegionMap() {
    var r = await fetch(chrome.runtime.getURL('data/ancestry/' + regionsFileName()))
    var data = await r.json()
    var m = {};
    for (var id in data) m[id] = data[id].displayName
    setState({ regionMap: m })
  }

  async function loadJourneyNameMap() {
    var r = await fetch(chrome.runtime.getURL('data/ancestry/ancestry_journey_names.json'))
    var data = await r.json()
    var m = {};
    for (var id in data) {
      m[id] = data[id].name
      var subs = data[id].subjourneys
      if (subs) { for (var subId in subs) m[subId] = subs[subId] }
    }
    setState({ journeyNameMap: m })
  }

  function resolveJourneyNames(nodes) {
    if (!s.journeyNameMap) return
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      n.displayName = s.journeyNameMap[n.id] || n.displayName || n.id
      if (n.communities && n.communities.length > 0) resolveJourneyNames(n.communities)
    }
  }

  function apiFetch(url, options) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage({
        action: 'apiFetch', url: url, options: options, domain: 'ancestry.com'
      }, function (response) {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message))
        if (!response || !response.success) return reject(new Error(response ? response.error : 'No response'))
        resolve(response.data)
      })
    })
  }

  async function fetchTests() {
    setState({ tests: [], testsLoading: true, statusMsg: '', matchCount: null, fetchStateBadge: '', fetchMsg: '', isFetching: false })
    try {
      var data = await apiFetch('https://www.ancestry.com/dna/insights/api/dnaSubnav/tests', { credentials: 'include', mode: 'cors' })
      setState({ tests: Array.isArray(data) ? data : [], testsLoading: false })
    } catch (err) {
      setState({ statusMsg: friendlyError(err.message), testsLoading: false })
    }
  }

  async function fetchMatchCount(guid) {
    var url = 'https://www.ancestry.com/discoveryui-matches/parents/list/api/matchCount/' + guid
    var opts = {
      method: 'POST', credentials: 'include', mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ lower: 0, upper: 10 })
    }
    setState({ matchCount: null, matchCountLoading: true })
    try {
      var data = await apiFetch(url, opts)
      setState({ matchCount: data, matchCountLoading: false })
    } catch (err) {
      setState({ matchCount: { error: friendlyError(err.message) }, matchCountLoading: false })
    }
  }

  // Determine whether the selected subject can be starred/tagged. Fetches the test role —
  // any role other than Guest means we have permission.
  // If allowed, also loads the custom tag groups (labels + group filter options).
  function checkCanEdit(guid) {
    return apiFetch('https://www.ancestry.com/dna/origins/secure/tests/' + guid + '/role', {
      credentials: 'include', mode: 'cors',
      headers: { 'Accept': 'application/json' }
    }).then(function (data) {
      var role = data && data.role ? data.role : null
      var ok = !!role && role !== 'Guest'
      setState({ canEdit: ok })
      fetchCustomTags(guid)
    }).catch(function () {
      setState({ canEdit: false })
    })
  }

  function fetchCustomTags(guid) {
    // Custom tag groups: [{ categoryId, label, tagId }]. Used for tag labels on cards
    // and the Group filter. Kept in memory only (not persisted to the DB).
    return apiFetch('https://www.ancestry.com/discoveryui-matches/parents/list/api/tags/custom/' + guid, {
      credentials: 'include', mode: 'cors',
      headers: { 'Accept': 'application/json' }
    }).then(function (data) {
      setState({ customTags: data })
    }).catch(function () { })
  }

  // The paternalCluster API returns which cluster (p1 or p2) of this kit is the paternal side.
  // Response: { clusterCode: 'p1'|'p2' } or {} when nothing is set.
  // Refetched every time a profile is selected.
  function fetchPaternalClusters(guid) {
    return apiFetch('https://www.ancestry.com/discoveryui-matches/cluster/api/paternalCluster/' + guid, {
      credentials: 'include', mode: 'cors',
      headers: { 'Accept': 'application/json' }
    }).then(function (data) {
      var code = data && typeof data === 'object' && data.clusterCode ? data.clusterCode : ''
      setState({ paternalCluster: code })
    }).catch(function () {
      setState({ paternalCluster: '' })
    })
  }

  var FETCH_DELAY = 500

  function getCurrentRegions(sm) {
    if (!sm) return null
    var r = sm.regions
    if (!r) return null
    if (Array.isArray(r)) return r
    var v = s.ethnicityVersion
    if (v && r[String(v)]) return r[String(v)]
    return null
  }

  var _matchSummaryCache = { sm: undefined, key: '', counts: {}, objectVersions: {}, hasAny: false }

  // Walk the stored matches once and remember per-version counts. Several
  // helpers below used to do their own full 200k+ pass on every render; with
  // this cache they all share one pass.
  function getMatchSummary(matches) {
    if (!matches) return { counts: {}, objectVersions: {}, hasAny: false }
    var key = _dataVersion + '|' + (s.ethnicityVersion || '')
    if (_matchSummaryCache.sm === matches && _matchSummaryCache.key === key) return _matchSummaryCache
    var counts = {}
    var objectVersions = {}
    var hasAny = false
    var keys = Object.keys(matches)
    for (var i = 0; i < keys.length; i++) {
      var m = matches[keys[i]]
      var r = m && m.regions
      if (!r) continue
      if (Array.isArray(r)) {
        if (r.length) hasAny = true
        var av = String(m.version || '2025')
        counts[av] = (counts[av] || 0) + 1
      } else {
        var rkeys = Object.keys(r)
        if (rkeys.length) hasAny = true
        for (var k = 0; k < rkeys.length; k++) {
          objectVersions[rkeys[k]] = true
          if (r[rkeys[k]]) counts[rkeys[k]] = (counts[rkeys[k]] || 0) + 1
        }
      }
    }
    _matchSummaryCache.sm = matches
    _matchSummaryCache.key = key
    _matchSummaryCache.counts = counts
    _matchSummaryCache.objectVersions = objectVersions
    _matchSummaryCache.hasAny = hasAny
    return _matchSummaryCache
  }

  // True when at least one stored match has regions for the given version.
  function hasVersionData(matches, version) {
    if (!matches) return false
    var v = String(version || s.ethnicityVersion || '2025')
    return !!getMatchSummary(matches).counts[v]
  }

  // True when a stored session has region data for ANY version. This lets a
  // profile fetched under an older build version still show its matches and
  // filtering options, so the user can switch the Version dropdown to view it.
  function hasAnyVersionData(matches) {
    return !!matches && getMatchSummary(matches).hasAny
  }

  // True when the Version dropdown is showing the active build version (the
  // one fetches are stored under). Fetch controls only apply to it.
  function isActiveVersion() {
    return String(s.regionsVersion || s.ethnicityVersion) === String(s.ethnicityVersion)
  }

  // Number of stored matches that have region data for the given version.
  function countMatchesForVersion(version) {
    if (!s.sessionMatches) return 0
    var v = String(version || s.ethnicityVersion || '2025')
    return getMatchSummary(s.sessionMatches).counts[v] || 0
  }

  // True when the given match has region data for the given version. Used to
  // keep the match list scoped to the version currently being viewed.
  function matchHasVersionData(match, version) {
    if (!match) return false
    var sm = s.sessionMatches && s.sessionMatches[match.sampleId]
    if (!sm || !sm.regions) return false
    var v = String(version || s.ethnicityVersion || '2025')
    if (Array.isArray(sm.regions)) return String(sm.version || '2025') === v
    return !!sm.regions[v]
  }

  // The fetch-state badge is version-aware: a "✓ N matches" badge always shows
  // the number of stored matches that have the version currently being viewed
  // (not the overall total, which can include matches without that version's
  // data). Progress/resume ("↻") badges describe the active fetch and are left
  // untouched.
  function fetchStateBadgeText() {
    var b = s.fetchStateBadge || ''
    if (b.charAt(0) === '\u21bb') return b
    if (!s.sessionMatches) return b
    var v = String(s.regionsVersion || s.ethnicityVersion)
    if (!hasVersionData(s.sessionMatches, v)) return b
    return '\u2713 ' + countMatchesForVersion(v) + ' matches'
  }

  function getFilterRegions(sm) {
    if (!sm || !sm.regions) return null
    if (Array.isArray(sm.regions)) return sm.regions
    var v = s.regionsVersion || s.ethnicityVersion
    if (v && sm.regions[String(v)]) return sm.regions[String(v)]
    return null
  }

  // True when Ancestry only exposes part of this match's regions (the card
  // shows a "Limited Data" pill for these). Matches without region data are
  // not treated as limited.
  function regionsAreLimited(regs) {
    if (!regs || !regs.length) return false
    var total = 0
    for (var i = 0; i < regs.length; i++) total += regs[i].percentage || 0
    return total < 100
  }

  function getRegionVersions() {
    // Cached via getMatchSummary: this used to walk every stored match on
    // every render (which made the filter bar lag on each keystroke).
    var versions = {}
    if (s.ethnicityVersion) versions[String(s.ethnicityVersion)] = true
    if (s.sessionMatches) {
      var present = getMatchSummary(s.sessionMatches).objectVersions
      var keys = Object.keys(present)
      for (var i = 0; i < keys.length; i++) versions[keys[i]] = true
    }
    return Object.keys(versions).sort(function (a, b) { return Number(b) - Number(a) })
  }

  function syncRegionVersions() {
    var versions = getRegionVersions()
    if (versions.length && versions.indexOf(s.regionsVersion) === -1) {
      if (s.ethnicityVersion && versions.indexOf(String(s.ethnicityVersion)) !== -1) {
        s.regionsVersion = String(s.ethnicityVersion)
      } else {
        s.regionsVersion = versions[0]
      }
    }
    return versions
  }

  // Versions that actually have stored region data (unlike getRegionVersions,
  // which always includes the active build version). Used to decide whether a
  // clear should target a single version or wipe the whole profile.
  function getDataVersions() {
    if (!s.sessionMatches) return []
    var present = getMatchSummary(s.sessionMatches).objectVersions
    return Object.keys(present).sort(function (a, b) { return Number(b) - Number(a) })
  }

  // Remove one version's region data (in memory and in the DB), keeping every
  // other version plus all matches, journeys and tags. When the active build
  // version is cleared, its fetch state is cleared too so the Fetch button
  // returns and the "✓ N matches" badge goes away.
  function clearVersionData(guid, version) {
    var v = String(version)
    if (s.sessionMatches) {
      var sids = Object.keys(s.sessionMatches)
      for (var i = 0; i < sids.length; i++) {
        var match = s.sessionMatches[sids[i]]
        if (!match || !match.regions) continue
        if (Array.isArray(match.regions)) {
          if (String(match.version || '2025') === v) { match.regions = null; match.version = null }
        } else {
          delete match.regions[v]
          if (Object.keys(match.regions).length === 0) match.regions = null
        }
      }
    }
    bumpDataVersion(true)
    _cachedRegionOpts = null
    _cachedJourneyOpts = null
    _cachedSubjourneyOpts = {}
    _regionOptState = null
    _journeyOptState = null
    _subjourneyOptState = null
    _regionOptsDirty = true
    _journeyOptsDirty = true
    _subjourneyOptsDirty = {}
    // Region filters belong to the version that was just removed.
    s.filters.regions = [{ region: '', pctMin: null, pctMax: null }]
    s.regionSearch = ''
    s.currentPage = 1
    if (typeof DB !== 'undefined') {
      var clearPromise = DB.deleteVersionRegions(guid, v)
      if (v === String(s.ethnicityVersion)) {
        clearPromise = clearPromise.then(function () { return DB.deleteFetchState(guid) })
        s.fetchStateBadge = ''
        s.fetchComplete = false
        s.buttonLabel = null
        s.showFetchOptions = false
      }
      clearPromise.catch(function (e) { console.log('[MatchFetch] clear version error:', e) })
    }
    syncRegionVersions()
    m.redraw()
  }

  function getCurrentVersion(sm) {
    if (!sm || !sm.regions) return null
    if (Array.isArray(sm.regions)) return sm.version || null
    var keys = Object.keys(sm.regions)
    return keys.length ? keys[keys.length - 1] : null
  }

  function setSessionRegions(sid, batchEntry) {
    var batchRegions = batchEntry && batchEntry.regions
    if (!batchRegions) return
    var sm = s.sessionMatches[sid]
    if (!sm.regions || Array.isArray(sm.regions)) {
      var prev = Array.isArray(sm.regions) ? sm.regions : null
      sm.regions = {}
      if (prev && sm.version) sm.regions[String(sm.version)] = prev
    }
    var key = s.ethnicityVersion || '2025'
    sm.regions[key] = batchRegions
  }

  function storeMatchData(guid, matchList, targetSids) {
    if (!s.sessionMatches) s.sessionMatches = {}
    if (targetSids) {
      var matchIndex = matchIndexFor(matchList)
      for (var si = 0; si < targetSids.length; si++) {
        var sid = targetSids[si]
        if (!sid) continue
        if (!s.sessionMatches[sid]) s.sessionMatches[sid] = {}
        if (s.profileData && s.profileData[sid]) {
          s.sessionMatches[sid].matchName = s.profileData[sid].matchName
          s.sessionMatches[sid].matchNameInitials = s.profileData[sid].matchNameInitials
          s.sessionMatches[sid].displayGender = s.profileData[sid].displayGender
          s.sessionMatches[sid].photoUrl = s.profileData[sid].photoUrl
        }
        var tm = matchIndex[sid]
        if (tm && tm.tags) s.sessionMatches[sid].tags = tm.tags
        if (s.batchEthnicityData && s.batchEthnicityData[sid]) setSessionRegions(sid, s.batchEthnicityData[sid])
        if (s.batchCommunitiesData && s.batchCommunitiesData[sid]) s.sessionMatches[sid].journeys = s.batchCommunitiesData[sid].branches
      }
      var filteredMatches = []
      for (var fi = 0; fi < targetSids.length; fi++) {
        var fm = matchIndex[targetSids[fi]]
        if (fm) filteredMatches.push(fm)
      }
      var fp = {}, fe = {}, fc = {}
      for (var si = 0; si < targetSids.length; si++) {
        var sid = targetSids[si]
        if (s.profileData && s.profileData[sid]) fp[sid] = s.profileData[sid]
        if (s.batchEthnicityData && s.batchEthnicityData[sid]) { fe[sid] = s.batchEthnicityData[sid]; fe[sid].version = s.ethnicityVersion || '2025' }
        if (s.batchCommunitiesData && s.batchCommunitiesData[sid]) fc[sid] = s.batchCommunitiesData[sid]
      }
      addOptionsFromSids(targetSids)
      bumpDataVersion()
      setState({ sessionMatches: s.sessionMatches })
      if (typeof DB !== 'undefined') DB.saveSession(guid, filteredMatches, fp, fe, fc)
    } else {
      var updatedSids = []
      if (matchList) {
        for (var mi = 0; mi < matchList.length; mi++) {
          var sid = matchList[mi].sampleId
          if (!sid) continue
          updatedSids.push(sid)
          if (!s.sessionMatches[sid]) s.sessionMatches[sid] = {}
          if (s.profileData && s.profileData[sid]) {
            s.sessionMatches[sid].matchName = s.profileData[sid].matchName
            s.sessionMatches[sid].matchNameInitials = s.profileData[sid].matchNameInitials
            s.sessionMatches[sid].displayGender = s.profileData[sid].displayGender
            s.sessionMatches[sid].photoUrl = s.profileData[sid].photoUrl
          }
          if (s.batchEthnicityData && s.batchEthnicityData[sid]) { setSessionRegions(sid, s.batchEthnicityData[sid]); s.batchEthnicityData[sid].version = s.ethnicityVersion || '2025' }
          if (s.batchCommunitiesData && s.batchCommunitiesData[sid]) s.sessionMatches[sid].journeys = s.batchCommunitiesData[sid].branches
          if (matchList[mi].tags) s.sessionMatches[sid].tags = matchList[mi].tags
        }
      }
      addOptionsFromSids(updatedSids)
      bumpDataVersion()
      setState({ sessionMatches: s.sessionMatches })
      if (typeof DB !== 'undefined') DB.saveSession(guid, matchList, s.profileData, s.batchEthnicityData, s.batchCommunitiesData)
    }
  }

  async function fetchMatchList(guid, mode, params) {
    s.currentPage = 1
    s.matchListData = null
    s.profileData = {}
    s.batchEthnicityData = {}
    s.batchCommunitiesData = {}
    s.sessionMatches = null
    var allMatches = []
    var sidIndex = {}
    var desiredCount = mode === 'cmRange' || mode === 'all' ? Infinity : (params.desiredCount || 100)
    var currentPage = 1
    var _progressDone = 0
    var _progressTotal = mode === 'cmRange' || mode === 'all' ? 300 : desiredCount * 3

    function saveState() {
      DB.saveFetchState(guid, 0, mode, params, currentPage)
      var label = mode === 'cmRange' ? allMatches.length + ' [' + params.range + ' cM] page ' + (currentPage - 1) : mode === 'all' ? allMatches.length + ' all page ' + (currentPage - 1) : allMatches.length + '/' + desiredCount + ' page ' + (currentPage - 1)
      setState({ fetchStateBadge: '\u21bb ' + label })
    }

    async function processPageChunks(guid, pageSampleIds) {
      var chunks = chunkArray(pageSampleIds, 24)
      for (var ci = 0; ci < chunks.length; ci++) {
        await processChunk24(guid, chunks[ci], ci * 24 + 1, pageSampleIds.length)
      }
    }

    async function processChunk24(guid, chunk, rangeStart, total) {
      setState({ fetchMsg: 'Fetching regions for matches ' + rangeStart + '-' + (rangeStart + chunk.length - 1) + ' of ' + total + '...' })
      var ethData = await fetchBatchEthnicity(guid, chunk)
      for (var i = 0; i < chunk.length; i++) s.batchEthnicityData[chunk[i]] = ethData[chunk[i]] || { regions: [] }
      if (s.regionMap) {
        for (var k in ethData) {
          var regions = ethData[k] && ethData[k].regions
          if (!regions) continue
          for (var ri = 0; ri < regions.length; ri++) regions[ri].displayName = s.regionMap[regions[ri].key] || regions[ri].key
        }
      }
      setState({ batchEthnicityData: s.batchEthnicityData })
      if (mode === 'count') { _progressDone += chunk.length; setProgress(_progressDone, _progressTotal) }
      await delay(FETCH_DELAY)
      setState({ fetchMsg: 'Fetching journeys for matches ' + rangeStart + '-' + (rangeStart + chunk.length - 1) + ' of ' + total + '...' })
      var comData = await fetchBatchCommunities(guid, chunk)
      for (var i = 0; i < chunk.length; i++) s.batchCommunitiesData[chunk[i]] = comData[chunk[i]] || { branches: [] }
      for (var ci = 0; ci < chunk.length; ci++) {
        var branches = s.batchCommunitiesData[chunk[ci]] && s.batchCommunitiesData[chunk[ci]].branches
        if (branches) resolveJourneyNames(branches)
      }
      storeMatchData(guid, s.matchListData && s.matchListData.matchList, chunk)
      if (mode === 'count') { _progressDone += chunk.length; setProgress(_progressDone, _progressTotal) }
      setState({ batchCommunitiesData: s.batchCommunitiesData })
    }

    function finishFetch() {
      bumpDataVersion(true)
      setState({ fetchMsg: '', fetchPct: '', isFetching: false, fetchComplete: true, buttonLabel: null })
      DB.saveFetchState(guid, 1, mode, params)
      var label = mode === 'cmRange' ? '\u2713 ' + allMatches.length + ' [' + params.range + ' cM]' : mode === 'all' ? '\u2713 ' + allMatches.length + ' all matches' : '\u2713 ' + allMatches.length + '/' + (params.desiredCount || '?') + ' matches'
      setState({ fetchStateBadge: label })
      try {
        chrome.notifications.create({
          type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon48.png'),
          title: 'MatchFetch',
          message: mode === 'cmRange' ? 'Fetched ' + allMatches.length + ' match' + (allMatches.length === 1 ? '' : 'es') + ' in range ' + params.range + ' cM' : 'Fetched ' + allMatches.length + (allMatches.length === 1 ? ' match' : ' matches')
        })
      } catch (e) { console.log('Notification error:', e) }
    }

    function findIncompleteSampleIds() {
      var result = []
      for (var i = 0; i < allMatches.length; i++) {
        var sid = allMatches[i].sampleId
        if (!sid) continue
        if (!s.batchEthnicityData[sid] || !s.batchCommunitiesData[sid]) result.push(sid)
      }
      return result
    }

    try {
      var fs = await DB.getFetchState(guid)
      if (fs && fs.status === 0) {
        var session = await DB.getSession(guid)
        if (session && session.matches && hasVersionData(session.matches, s.ethnicityVersion)) {
          var sm = session.matches
          var sids = Object.keys(sm)
          for (var i = 0; i < sids.length; i++) {
            var m = sm[sids[i]]
            allMatches.push({ sampleId: sids[i], relationship: m.relationship || {}, createdDate: m.createdDate || null })
            sidIndex[sids[i]] = true
            s.profileData[sids[i]] = { matchName: m.matchName, matchNameInitials: m.matchNameInitials, displayGender: m.displayGender, photoUrl: m.photoUrl }
            if (m.journeys) {
              s.batchCommunitiesData[sids[i]] = { branches: m.journeys }
              resolveJourneyNames(s.batchCommunitiesData[sids[i]].branches)
              if (sm[sids[i]]) sm[sids[i]].journeys = s.batchCommunitiesData[sids[i]].branches
            }
            if (m.regions) { var curR = getCurrentRegions(m); if (curR) s.batchEthnicityData[sids[i]] = { regions: curR } }
          }
          s.matchListData = { matchList: allMatches }
          s.sessionMatches = sm
          currentPage = fs.nextPage || 1
          mode = fs.mode || mode
          params = fs.params || params
          desiredCount = mode === 'cmRange' || mode === 'all' ? Infinity : (params.desiredCount || 100)
          setState({ matchListData: s.matchListData, profileData: s.profileData, batchEthnicityData: s.batchEthnicityData, batchCommunitiesData: s.batchCommunitiesData, sessionMatches: s.sessionMatches })
        }
      }

      saveState()
      DB.setProfileName(guid, currentTestName())
      if (mode === 'count') { _progressDone = allMatches.length; setProgress(_progressDone, _progressTotal) }
      var incomplete = findIncompleteSampleIds()
      debugLog('resume: mode=' + mode + ' have=' + allMatches.length + (mode === 'cmRange' ? '' : ' target=' + desiredCount) + ' incomplete=' + incomplete.length)

      if (allMatches.length >= desiredCount) {
        if (incomplete.length === 0) { finishFetch(); return }
        setState({ fetchMsg: 'Resuming: processing data for ' + incomplete.length + ' matches...' })
        await processPageChunks(guid, incomplete)
        finishFetch()
        return
      }

      if (incomplete.length > 0) {
        setState({ fetchMsg: 'Resuming: processing ' + incomplete.length + ' existing matches first...' })
        await processPageChunks(guid, incomplete)
      }

      var hasMore = true
      while (true) {
        var remaining = mode === 'cmRange' || mode === 'all' ? 1 : (desiredCount - allMatches.length)
        if (remaining <= 0 || !hasMore) break

        var msg = mode === 'cmRange' ? 'Fetching match list for range ' + params.range + ' cM... (' + allMatches.length + ' matches)' : mode === 'all' ? 'Fetching all matches... (' + allMatches.length + ' matches)' : 'Fetching match list... (' + allMatches.length + '/' + desiredCount + ')'
        setState({ fetchMsg: msg })
        var url = 'https://www.ancestry.com/discoveryui-matches/parents/list/api/matchList/' + guid + '?itemsPerPage=100&currentPage=' + currentPage
        if (mode === 'cmRange') url += '&sharedDna=' + params.range
        debugLog('page ' + currentPage + ' mode=' + mode + ' url=' + url)

        var data = await apiFetch(url, { credentials: 'include', mode: 'cors', headers: { 'Accept': 'application/json' } })
        var matches = data.matchList
        if (!Array.isArray(matches)) break

        var newSids = []
        var limit = mode === 'cmRange' || mode === 'all' ? Infinity : desiredCount
        for (var i = 0; i < matches.length && allMatches.length < limit; i++) {
          var sid = matches[i].sampleId
          if (!sid || sidIndex[sid]) continue
          sidIndex[sid] = true
          allMatches.push(matches[i])
          newSids.push(sid)
        }
        if (allMatches.length > desiredCount) allMatches = allMatches.slice(0, desiredCount)
        s.matchListData = { matchList: allMatches }
        setState({ matchListData: s.matchListData })
        if (mode === 'count') { _progressDone += newSids.length; setProgress(_progressDone, _progressTotal) }

        if (mode === 'cmRange' || mode === 'all') {
          if (data.isLastPage === true) hasMore = false
          else if (data.isLastPage === undefined) hasMore = matches.length >= 100
          else hasMore = matches.length > 0
        } else {
          hasMore = matches.length >= 100
        }
        debugLog('  got ' + newSids.length + ' new, total=' + allMatches.length + ' next=' + (currentPage + 1) + ' hasMore=' + hasMore + ' isLastPage=' + data.isLastPage)

        if (newSids.length === 0) {
          var missingPageSids = []
          for (var mi = 0; mi < matches.length; mi++) {
            var sid = matches[mi].sampleId
            if (sid && (!s.batchEthnicityData[sid] || !s.batchCommunitiesData[sid])) missingPageSids.push(sid)
          }
          if (missingPageSids.length > 0) {
            await fetchProfileData(guid, missingPageSids)
            storeMatchData(guid, s.matchListData && s.matchListData.matchList, missingPageSids)
            await processPageChunks(guid, missingPageSids)
          }
          currentPage++
          saveState()
        } else {
          await fetchProfileData(guid, newSids)
          storeMatchData(guid, allMatches, newSids)
          await processPageChunks(guid, newSids)
          currentPage++
          saveState()
        }

        await delay(FETCH_DELAY)
      }

      finishFetch()
    } catch (err) {
      bumpDataVersion(true)
      setState({ isFetching: false, fetchMsg: '' })
      restoreFetchUI(guid)
    }
  }

  async function checkForNewMatches(guid) {
    var allNewSids = []
    var currentPage = 1
    var existingSids = {}
    var inList = {}
    if (s.matchListData && s.matchListData.matchList) {
      for (var li = 0; li < s.matchListData.matchList.length; li++) inList[s.matchListData.matchList[li].sampleId] = true
    }
    if (s.sessionMatches) {
      var keys = Object.keys(s.sessionMatches)
      for (var i = 0; i < keys.length; i++) {
        var existingMatch = s.sessionMatches[keys[i]]
        if (existingMatch && existingMatch.regions && existingMatch.journeys) existingSids[keys[i]] = true
      }
    }

    try {
      setState({ fetchMsg: 'Checking for new matches...', isFetching: true })

      while (true) {
        setState({ fetchMsg: 'Checking for new matches... (page ' + currentPage + ')' })
        var url = 'https://www.ancestry.com/discoveryui-matches/parents/list/api/matchList/' + guid + '?itemsPerPage=100&currentPage=' + currentPage + '&sort=DATE'
        var data = await apiFetch(url, { credentials: 'include', mode: 'cors', headers: { 'Accept': 'application/json' } })
        var matches = data.matchList
        if (!Array.isArray(matches)) break

        var pageNewSids = []
        for (var i = 0; i < matches.length; i++) {
          var sid = matches[i].sampleId
          if (sid && !existingSids[sid]) {
            pageNewSids.push(sid)
            allNewSids.push(sid)
            if (!s.matchListData) s.matchListData = { matchList: [] }
            if (!inList[sid]) { s.matchListData.matchList.push(matches[i]); inList[sid] = true }
          }
        }
        setState({ matchListData: s.matchListData })
        if (pageNewSids.length === 0) break

        await fetchProfileData(guid, pageNewSids)
        storeMatchData(guid, s.matchListData && s.matchListData.matchList, pageNewSids)

        var chunks = chunkArray(pageNewSids, 24)
        for (var ci = 0; ci < chunks.length; ci++) {
          var chunk = chunks[ci]
          setState({ fetchMsg: 'Fetching regions for new matches ' + (ci * 24 + 1) + '-' + (ci * 24 + chunk.length) + ' of ' + allNewSids.length + '...' })
          var ethData = await fetchBatchEthnicity(guid, chunk)
          for (var e = 0; e < chunk.length; e++) s.batchEthnicityData[chunk[e]] = ethData[chunk[e]] || { regions: [] }
          if (s.regionMap) {
            for (var k in ethData) {
              var regions = ethData[k] && ethData[k].regions
              if (!regions) continue
              for (var ri = 0; ri < regions.length; ri++) regions[ri].displayName = s.regionMap[regions[ri].key] || regions[ri].key
            }
          }
          setState({ batchEthnicityData: s.batchEthnicityData })
          await delay(FETCH_DELAY)

          setState({ fetchMsg: 'Fetching journeys for new matches ' + (ci * 24 + 1) + '-' + (ci * 24 + chunk.length) + ' of ' + allNewSids.length + '...' })
          var comData = await fetchBatchCommunities(guid, chunk)
          for (var c = 0; c < chunk.length; c++) s.batchCommunitiesData[chunk[c]] = comData[chunk[c]] || { branches: [] }
          for (var cci = 0; cci < chunk.length; cci++) {
            var branches = s.batchCommunitiesData[chunk[cci]] && s.batchCommunitiesData[chunk[cci]].branches
            if (branches) resolveJourneyNames(branches)
          }
          storeMatchData(guid, s.matchListData && s.matchListData.matchList, chunk)
          setState({ batchCommunitiesData: s.batchCommunitiesData })
        }

        currentPage++
        await delay(FETCH_DELAY)
      }

      bumpDataVersion(true)
      setState({ isFetching: false, fetchMsg: '', statusMsg: allNewSids.length > 0 ? 'Added ' + allNewSids.length + ' new match(es)' : 'No new matches found' })
    } catch (err) {
      bumpDataVersion(true)
      setState({ isFetching: false, fetchMsg: '', statusMsg: 'Error: ' + friendlyError(err.message) })
    }
  }

  function restoreFetchUI(guid) {
    return DB.getFetchState(guid).then(function (fs) {
      if (fs && fs.status === 0) {
        if (fs.mode === 'cmRange') {
          setState({ mode: 'cmRange', cmRangeMin: '', cmRangeMax: '' })
          var parts = (fs.params && fs.params.range || '').split('-')
          if (parts.length === 2) setState({ cmRangeMin: parts[0], cmRangeMax: parts[1] })
        } else if (fs.mode === 'all') {
          setState({ mode: 'all' })
        } else {
          var count = fs.params && fs.params.desiredCount || 0
          if (count > 0) setState({ mode: 'count', desiredCount: String(count) })
        }
        setState({ showFetchOptions: false, buttonLabel: 'Resume', statusMsg: 'Previous fetch incomplete \u2014 click Resume to continue' })
        return DB.countMatches(guid).then(function (c) {
          setState({ fetchStateBadge: '\u21bb ' + c + ' fetched (page ' + (fs.nextPage || 1) + ')' })
        })
      } else if (fs && fs.status === 1) {
        setState({ mode: fs.mode || 'all' })
        return DB.countMatches(guid).then(function (c) {
          setState({ showFetchOptions: false, fetchComplete: true, fetchStateBadge: '\u2713 ' + c + ' matches' })
        })
      } else {
        setState({ showFetchOptions: false, fetchComplete: false, buttonLabel: null, fetchStateBadge: '' })
        return DB.countMatches(guid).then(function (c) {
          if (c > 0) setState({ mode: 'all', showFetchOptions: false, fetchComplete: true, fetchStateBadge: '\u2713 ' + c + ' matches' })
        })
      }
    })
  }

  function setProgress(current, total) {
    var pct = total > 0 ? Math.min(current / total * 100, 100) : 0
    var t = pct / 100
    var r, g, b
    if (t < 0.5) { var f = t * 2; r = 239; g = Math.round(68 + f * (168 - 68)); b = Math.round(68 + f * (129 - 68)) }
    else { var f = (t - 0.5) * 2; r = Math.round(239 - f * (239 - 34)); g = Math.round(168 + f * (197 - 168)); b = Math.round(129 - f * (129 - 94)) }
    setState({ fetchProgress: pct, fetchPct: 'progress' })
    var el = document.getElementById('fetchBarFill')
    if (el) { el.style.width = pct + '%'; el.style.background = 'rgb(' + r + ',' + g + ',' + b + ')' }
    var pctEl = document.getElementById('fetchPct')
    if (pctEl) { pctEl.textContent = Math.round(pct) + '%'; pctEl.style.color = 'rgb(' + r + ',' + g + ',' + b + ')' }
  }

  async function fetchProfileData(guid, sampleIds) {
    var chunks = chunkArray(sampleIds, 100)
    var allProfiles = {}
    for (var idx = 0; idx < chunks.length; idx++) {
      setState({ fetchMsg: 'Fetching profile data... (' + (idx * 100 + 1) + '-' + Math.min((idx + 1) * 100, sampleIds.length) + ' of ' + sampleIds.length + ')' })
      var profiles = await apiFetch('https://www.ancestry.com/discoveryui-matches/cluster/api/profileData/' + guid, {
        method: 'POST', credentials: 'include', mode: 'cors',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ matchSampleIds: chunks[idx] })
      })
      for (var k in profiles) allProfiles[k] = profiles[k]
      await delay(FETCH_DELAY)
    }
    for (var k in allProfiles) s.profileData[k] = allProfiles[k]
    setState({ profileData: s.profileData })
  }

  function fetchBatchEthnicity(guid, sampleIds) {
    return apiFetch('https://www.ancestry.com/dna/origins/secure/compare/' + guid + '/batchEthnicity', {
      method: 'PUT', credentials: 'include', mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(sampleIds)
    })
  }

  function fetchBatchCommunities(guid, sampleIds) {
    return apiFetch('https://www.ancestry.com/dna/origins/secure/compare/' + guid + '/batchCommunities', {
      method: 'POST', credentials: 'include', mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(sampleIds)
    })
  }

  function debugLog(msg) {
    console.log('[MatchFetch] ' + msg)
  }

  function matchSideCode(m) {
    return m.matchClusterCode || (s.sessionMatches && s.sessionMatches[m.sampleId] && s.sessionMatches[m.sampleId].matchClusterCode) || ''
  }

  function matchSide(m) {
    var code = matchSideCode(m)
    if (code === 'both') return 'both'
    if (code === 'no_call') return 'unassigned'
    if (s.paternalCluster && code === s.paternalCluster) return 'paternal'
    if (s.paternalCluster && (code === 'p1' || code === 'p2')) return 'maternal'
    return ''
  }

  // Build the match predicate once per filter change. Hoisting the lowercase
  // name and the selected journey/subjourney maps out of the loop avoids
  // allocating them again for every one of the stored matches.
  function buildMatchFilter() {
    readFilters()
    var f = s.filters
    var name = f.name ? String(f.name).toLowerCase() : ''
    var cmMin = f.cmMin
    var cmMax = f.cmMax
    var journeyRows = []
    var selectedJourneys = {}
    var selectedSubs = {}
    var jf = f.journeys || []
    for (var aj = 0; aj < jf.length; aj++) {
      var rr = jf[aj]
      if (!rr || !rr.journey) continue
      journeyRows.push(rr)
      selectedJourneys[rr.journey] = true
      if (rr.subjourney) selectedSubs[rr.subjourney] = true
    }
    var hasJourneyFilter = journeyRows.length > 0
    var journeyOnlyRequested = !!f.journeyOnly && hasJourneyFilter
    var subOnlyRequested = !!f.subjourneyOnly && Object.keys(selectedSubs).length > 0
    var group = f.group
    var starredOnly = f.starredOnly
    var side = f.side
    var hideLimited = f.hideLimited
    var activeRegions = s._activeRegionFilters ? s._activeRegionFilters.slice() : []
    var checkTags = !!(group || starredOnly)
    var hasFilters = !!(name || cmMin != null || cmMax != null || hasJourneyFilter || group || starredOnly || side || activeRegions.length || hideLimited)
    if (!hasFilters) return null

    return function (m) {
      var p = s.profileData && s.profileData[m.sampleId] || {}
      if (name) {
        var n = (p.matchName || '').toLowerCase()
        if (n.indexOf(name) === -1 && (p.matchNameInitials || '').toLowerCase().indexOf(name) === -1) return false
      }
      if (cmMin != null || cmMax != null) {
        var cm = m.relationship && m.relationship.sharedCentimorgans
        if (cm == null) return false
        if (cmMin != null && cm < cmMin) return false
        if (cmMax != null && cm > cmMax) return false
      }
      if (hasJourneyFilter) {
        var sm = s.sessionMatches && s.sessionMatches[m.sampleId]
        var branches = sm && sm.journeys
        for (var ji = 0; ji < journeyRows.length; ji++) {
          var row = journeyRows[ji]
          var jbranch = null
          if (branches) {
            for (var bi = 0; bi < branches.length; bi++) {
              if (branches[bi].id === row.journey) { jbranch = branches[bi]; break }
            }
          }
          if (!jbranch) return false
          if (row.subjourney) {
            var comms = jbranch.communities || []
            var subFound = false
            for (var ci = 0; ci < comms.length; ci++) {
              if (comms[ci].id === row.subjourney) { subFound = true; break }
            }
            if (!subFound) return false
          }
        }
        // "Only this journey" (on any row) means the match may not belong to
        // any journey other than the selected ones, so ticking it on e.g.
        // Puerto Rico and Dominican Republic shows matches with only those two.
        if (journeyOnlyRequested && branches) {
          for (var bj = 0; bj < branches.length; bj++) {
            var bid = branches[bj].id
            if (bid && !selectedJourneys[bid]) return false
          }
        }
        // Same idea for subjourneys.
        if (subOnlyRequested && branches) {
          for (var bi2 = 0; bi2 < branches.length; bi2++) {
            var comms2 = branches[bi2].communities || []
            for (var ci2 = 0; ci2 < comms2.length; ci2++) {
              var cid = comms2[ci2].id
              if (cid && !selectedSubs[cid]) return false
            }
          }
        }
      }
      if (checkTags) {
        var tsm = s.sessionMatches && s.sessionMatches[m.sampleId]
        var tags = tsm && tsm.tags
        if (group && !(tags && tags[group] !== undefined)) return false
        if (starredOnly && !(tags && tags['2'] !== undefined)) return false
      }
      if (side && matchSide(m) !== side) return false
      if (activeRegions.length) {
        var rsm = s.sessionMatches && s.sessionMatches[m.sampleId]
        var regs = getFilterRegions(rsm)
        for (var fi = 0; fi < activeRegions.length; fi++) {
          var rf = activeRegions[fi]
          if (!rf.region) continue
          // A max of 0 means "at most 0%", i.e. "must NOT have this region":
          // keep matches where the region is absent or contributes 0%. This is
          // still an ordinary AND condition, so it combines with every other
          // filter and with other region rows.
          if (rf.pctMax != null && rf.pctMax === 0) {
            var hasRegion = false
            if (rf.region.indexOf('__macro__') === 0) {
              var exMacroKey = rf.region.slice(9)
              if (regs) {
                for (var exRi = 0; exRi < regs.length; exRi++) {
                  if ((regs[exRi].macroRegionKey || '') === exMacroKey && (regs[exRi].percentage || 0) > 0) { hasRegion = true; break }
                }
              }
            } else if (regs) {
              for (var exRi2 = 0; exRi2 < regs.length; exRi2++) {
                if ((regs[exRi2].displayName || regs[exRi2].key || '') === rf.region && (regs[exRi2].percentage || 0) > 0) { hasRegion = true; break }
              }
            }
            if (hasRegion) return false
            continue
          }
          // Existing include logic (unchanged) applies to every other range.
          var ok = false
          if (rf.region.indexOf('__macro__') === 0) {
            var mkey = rf.region.slice(9)
            var totalPct = 0
            if (regs) {
              for (var ri = 0; ri < regs.length; ri++) {
                if ((regs[ri].macroRegionKey || '') === mkey) totalPct += regs[ri].percentage || 0
              }
            }
            if (totalPct > 0) {
              ok = true
              if (rf.pctMin != null && totalPct < rf.pctMin) ok = false
              if (rf.pctMax != null && totalPct > rf.pctMax) ok = false
            }
          } else {
            if (regs) {
              for (var ri2 = 0; ri2 < regs.length; ri2++) {
                if ((regs[ri2].displayName || regs[ri2].key || '') === rf.region) {
                  ok = true
                  var pct = regs[ri2].percentage
                  if (rf.pctMin != null && (pct == null || pct < rf.pctMin)) ok = false
                  if (rf.pctMax != null && (pct == null || pct > rf.pctMax)) ok = false
                  if (ok) break
                }
              }
            }
          }
          if (!ok) return false
        }
      }
      if (hideLimited) {
        var limSm = s.sessionMatches && s.sessionMatches[m.sampleId]
        if (regionsAreLimited(limSm ? getFilterRegions(limSm) : null)) return false
      }
      return true
    }
  }

  var _cachedRegionOpts = null
  var _regionOptState = null
  var _regionOptsDirty = true
  // True while one of the filter dropdowns has focus. The native select popup is
  // open during this time, so we keep the option lists stable until it closes:
  // rewriting <option> children underneath an open menu can close/replace it.
  var _filterSelectFocused = false

  // Option lists are built from a small in-memory map of names, not by
  // rescanning every stored match. The map is built once per profile/version,
  // then updated as each fetch chunk arrives so the dropdowns stay live.
  function regionOptionsKey() {
    return (s.selectedGuid || '') + '|' + _dataVersion + '|' + (s.regionsVersion || s.ethnicityVersion || '')
  }

  function addRegionsToGroups(macroGroups, regs) {
    if (!regs) return false
    var added = false
    for (var ri = 0; ri < regs.length; ri++) {
      var name = regs[ri].displayName || regs[ri].key
      var mkey = regs[ri].macroRegionKey || 'other'
      if (!name) continue
      if (!macroGroups[mkey]) macroGroups[mkey] = {}
      if (!macroGroups[mkey][name]) {
        macroGroups[mkey][name] = true
        added = true
      }
    }
    return added
  }

  function ensureRegionOptState() {
    var key = regionOptionsKey()
    if (!_regionOptState || _regionOptState.key !== key) {
      var macroGroups = {}
      if (s.sessionMatches) {
        var sids = Object.keys(s.sessionMatches)
        for (var i = 0; i < sids.length; i++) addRegionsToGroups(macroGroups, getFilterRegions(s.sessionMatches[sids[i]]))
      }
      _regionOptState = { key: key, macroGroups: macroGroups }
      _regionOptsDirty = true
    }
    return _regionOptState
  }

  function buildRegionOptions() {
    var opts = [{ value: '', label: 'All' }]
    var macroGroups = _regionOptState ? _regionOptState.macroGroups : {}
    var macroKeys = Object.keys(macroGroups).sort()
    for (var mi = 0; mi < macroKeys.length; mi++) {
      var mkey = macroKeys[mi]
      var names = Object.keys(macroGroups[mkey]).sort()
      opts.push({ value: '__macro__' + mkey, label: titleize(mkey), isMacro: true })
      for (var ni = 0; ni < names.length; ni++) opts.push({ value: names[ni], label: '\u00A0\u00A0' + names[ni] })
    }
    return opts
  }

  function getRegionOptions() {
    var state = ensureRegionOptState()
    var stale = !_cachedRegionOpts || _regionOptsDirty
    if (stale && (!_cachedRegionOpts || !_filterSelectFocused)) {
      _cachedRegionOpts = buildRegionOptions()
      _regionOptsDirty = false
    }
    return _cachedRegionOpts || buildRegionOptions()
  }

  var _cachedJourneyOpts = null
  var _journeyOptState = null
  var _journeyOptsDirty = true

  function journeyOptionsKey() {
    return (s.selectedGuid || '') + '|' + _dataVersion + '|' + (s.sessionMatches ? '1' : '0')
  }

  function addJourneysToKnown(known, branches) {
    if (!branches) return false
    var added = false
    for (var bi = 0; bi < branches.length; bi++) {
      var id = branches[bi] && branches[bi].id
      if (!id || known[id]) continue
      known[id] = branches[bi].displayName || id
      added = true
    }
    return added
  }

  function ensureJourneyOptState() {
    var key = journeyOptionsKey()
    if (!_journeyOptState || _journeyOptState.key !== key) {
      var known = {}
      if (s.sessionMatches) {
        var sids = Object.keys(s.sessionMatches)
        for (var i = 0; i < sids.length; i++) {
          addJourneysToKnown(known, s.sessionMatches[sids[i]] && s.sessionMatches[sids[i]].journeys)
        }
      }
      _journeyOptState = { key: key, known: known }
      _journeyOptsDirty = true
    }
    return _journeyOptState
  }

  function buildJourneyOptions() {
    var known = _journeyOptState ? _journeyOptState.known : {}
    var ids = Object.keys(known)
    var items = []
    for (var i = 0; i < ids.length; i++) items.push({ value: ids[i], label: known[ids[i]] })
    items.sort(function (a, b) { return a.label.localeCompare(b.label) })
    var opts = [{ value: '', label: 'All' }]
    for (var j = 0; j < items.length; j++) opts.push(items[j])
    return opts
  }

  function getJourneyOptions() {
    var state = ensureJourneyOptState()
    var stale = !_cachedJourneyOpts || _journeyOptsDirty
    if (stale && (!_cachedJourneyOpts || !_filterSelectFocused)) {
      _cachedJourneyOpts = buildJourneyOptions()
      _journeyOptsDirty = false
    }
    return _cachedJourneyOpts || buildJourneyOptions()
  }

  function refreshJourneyOptions() {
    _cachedJourneyOpts = null
    _journeyOptsDirty = true
  }

  var _cachedSubjourneyOpts = {}
  var _subjourneyOptState = null
  var _subjourneyOptsDirty = {}

  function subjourneyOptionsKey() {
    return (s.selectedGuid || '') + '|' + _dataVersion + '|' + (s.sessionMatches ? '1' : '0')
  }

  // Matches store journeys as a tree (branches -> communities). Collect each
  // branch's communities once, then reuse that small map to build per-journey
  // dropdowns without rescanning every match.
  function addSubjourneysToState(byJourney, branches) {
    if (!branches) return []
    var changed = []
    for (var bi = 0; bi < branches.length; bi++) {
      var branch = branches[bi]
      if (!branch || !branch.id) continue
      var known = byJourney[branch.id]
      if (!known) known = byJourney[branch.id] = {}
      var comms = branch.communities
      if (!comms) continue
      var added = false
      for (var ci = 0; ci < comms.length; ci++) {
        var id = comms[ci] && comms[ci].id
        if (!id || known[id]) continue
        known[id] = comms[ci].displayName || id
        added = true
      }
      if (added) changed.push(branch.id)
    }
    return changed
  }

  function ensureSubjourneyOptState() {
    var key = subjourneyOptionsKey()
    if (!_subjourneyOptState || _subjourneyOptState.key !== key) {
      var byJourney = {}
      if (s.sessionMatches) {
        var sids = Object.keys(s.sessionMatches)
        for (var i = 0; i < sids.length; i++) {
          addSubjourneysToState(byJourney, s.sessionMatches[sids[i]] && s.sessionMatches[sids[i]].journeys)
        }
      }
      _subjourneyOptState = { key: key, byJourney: byJourney }
      _cachedSubjourneyOpts = {}
      _subjourneyOptsDirty = {}
    }
    return _subjourneyOptState
  }

  function buildSubjourneyOptions(journeyId) {
    var opts = [{ value: '', label: 'All' }]
    if (!journeyId) return opts
    var known = (_subjourneyOptState && _subjourneyOptState.byJourney[journeyId]) || {}
    var ids = Object.keys(known)
    var items = []
    for (var i = 0; i < ids.length; i++) items.push({ value: ids[i], label: known[ids[i]] })
    items.sort(function (a, b) { return a.label.localeCompare(b.label) })
    for (var j = 0; j < items.length; j++) opts.push(items[j])
    return opts
  }

  function getSubjourneyOptions(journeyId) {
    if (!journeyId) return [{ value: '', label: 'All' }]
    ensureSubjourneyOptState()
    var cached = _cachedSubjourneyOpts[journeyId]
    var stale = !cached || _subjourneyOptsDirty[journeyId]
    if (stale && (!cached || !_filterSelectFocused)) {
      _cachedSubjourneyOpts[journeyId] = buildSubjourneyOptions(journeyId)
      _subjourneyOptsDirty[journeyId] = false
    }
    return _cachedSubjourneyOpts[journeyId] || buildSubjourneyOptions(journeyId)
  }

  function refreshSubjourneyOptions(journeyId) {
    if (!journeyId) return
    ensureSubjourneyOptState()
    _cachedSubjourneyOpts[journeyId] = null
    _subjourneyOptsDirty[journeyId] = true
  }

  // Add option names from newly stored matches. Called as fetch chunks land, so
  // the dropdowns update live without ever rescanning the whole collection.
  function addOptionsFromSids(sids) {
    if (!sids || !sids.length) return
    var regionKey = regionOptionsKey()
    if (_regionOptState && _regionOptState.key === regionKey) {
      var regionsAdded = false
      for (var i = 0; i < sids.length; i++) {
        var sm = s.sessionMatches && s.sessionMatches[sids[i]]
        if (addRegionsToGroups(_regionOptState.macroGroups, getFilterRegions(sm))) regionsAdded = true
      }
      if (regionsAdded) _regionOptsDirty = true
    }
    var journeyKey = journeyOptionsKey()
    if (_journeyOptState && _journeyOptState.key === journeyKey) {
      var journeysAdded = false
      for (var j = 0; j < sids.length; j++) {
        var jm = s.sessionMatches && s.sessionMatches[sids[j]]
        if (addJourneysToKnown(_journeyOptState.known, jm && jm.journeys)) journeysAdded = true
      }
      if (journeysAdded) _journeyOptsDirty = true
    }
    var subKey = subjourneyOptionsKey()
    if (_subjourneyOptState && _subjourneyOptState.key === subKey) {
      for (var k = 0; k < sids.length; k++) {
        var km = s.sessionMatches && s.sessionMatches[sids[k]]
        var changed = addSubjourneysToState(_subjourneyOptState.byJourney, km && km.journeys)
        for (var c = 0; c < changed.length; c++) _subjourneyOptsDirty[changed[c]] = true
      }
    }
  }

  // True when the given journey has any subjourneys in the loaded matches
  // (options always include the "All" entry, so more than one means it has some).
  function hasSubsForJourney(journeyId) {
    return !!journeyId && getSubjourneyOptions(journeyId).length > 1
  }

  // True when at least one selected journey has subjourneys, so the subjourney
  // search box is only shown when it can actually do something.
  function anyJourneyHasSubs() {
    var rows = s.filters.journeys || []
    for (var i = 0; i < rows.length; i++) if (rows[i] && hasSubsForJourney(rows[i].journey)) return true
    return false
  }

  // Number of journey rows with a journey selected.
  function countSelectedJourneys() {
    var n = 0
    var rows = s.filters.journeys || []
    for (var i = 0; i < rows.length; i++) if (rows[i] && rows[i].journey) n++
    return n
  }

  // Number of journey rows with a subjourney selected.
  function countSelectedSubjourneys() {
    var n = 0
    var rows = s.filters.journeys || []
    for (var i = 0; i < rows.length; i++) if (rows[i] && rows[i].subjourney) n++
    return n
  }

  function getGroupOptions() {
    var opts = [{ value: '', label: 'All' }]
    if (!s.customTags) return opts
    for (var i = 0; i < s.customTags.length; i++) {
      opts.push({ value: String(s.customTags[i].tagId), label: s.customTags[i].label })
    }
    return opts
  }

  function filterSelectOptions(opts, query, keepValue) {
    if (!query) return opts
    var q = String(query).trim().toLowerCase()
    if (!q) return opts
    var out = []
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i]
      if (!o.value || o.value === keepValue || (o.label || '').toLowerCase().indexOf(q) !== -1) out.push(o)
    }
    return out
  }

  function filterRegionOptions(opts, query, keepValue) {
    if (!query) return opts
    var q = String(query).trim().toLowerCase()
    if (!q) return opts
    var out = []
    var curMacro = null
    var macroMatches = false
    var children = []
    function flushMacro() {
      if (!curMacro) return
      if (macroMatches || children.length) {
        out.push(curMacro)
        for (var ci = 0; ci < children.length; ci++) out.push(children[ci])
      }
      curMacro = null
      macroMatches = false
      children = []
    }
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i]
      if (!o.value) { out.push(o); continue }
      if (o.isMacro) {
        flushMacro()
        curMacro = o
        macroMatches = (o.value === keepValue) || (o.label || '').toLowerCase().indexOf(q) !== -1
        continue
      }
      if (macroMatches || o.value === keepValue || (o.label || '').toLowerCase().indexOf(q) !== -1) {
        children.push(o)
      }
    }
    flushMacro()
    return out
  }

  function readFilters() {
    var el = document.getElementById('filterName')
    var f = s.filters
    f.name = el ? el.value : ''
    f.cmMin = parseFloat(document.getElementById('filterCmMin') ? document.getElementById('filterCmMin').value : '') || null
    if (f.cmMin != null) f.cmMin = Math.max(6, f.cmMin)
    f.cmMax = parseFloat(document.getElementById('filterCmMax') ? document.getElementById('filterCmMax').value : '') || null
    if (f.cmMax != null) f.cmMax = Math.min(3490, f.cmMax)
    var groupEl = document.getElementById('filterGroup')
    f.group = groupEl ? groupEl.value : ''
    f.starredOnly = document.getElementById('filterStarred') ? document.getElementById('filterStarred').checked : false
    f.hideLimited = document.getElementById('filterHideLimited') ? document.getElementById('filterHideLimited').checked : false
    var sideEl = document.getElementById('filterSide')
    f.side = sideEl ? sideEl.value : ''
    // Build the active region filters from state rather than from the DOM.
    // The region <select> options get filtered by the search box, which can
    // make a <select> momentarily reset its value; reading the DOM here would
    // then silently drop an already-selected region.
    s._activeRegionFilters = []
    var rrows = s.filters.regions || []
    for (var ri = 0; ri < rrows.length; ri++) {
      var rrow = rrows[ri]
      if (!rrow || !rrow.region) continue
      s._activeRegionFilters.push({
        region: rrow.region,
        pctMin: rrow.pctMin != null ? rrow.pctMin : null,
        pctMax: rrow.pctMax != null ? rrow.pctMax : null
      })
    }
  }

  function applyFilterChange() {
    cancelNameFilterInput()
    readFilters()
    s.currentPage = 1
  }

  var _nameFilterTimer = null

  // Name and numeric filters walk every stored match. Debounce them so typing
  // stays responsive at 200k+ matches instead of re-filtering on each keystroke.
  function scheduleFilterChange() {
    if (_nameFilterTimer) clearTimeout(_nameFilterTimer)
    _nameFilterTimer = setTimeout(function () {
      _nameFilterTimer = null
      applyFilterChange()
      m.redraw()
    }, 150)
  }

  function onNameFilterInput() {
    scheduleFilterChange()
  }

  function cancelNameFilterInput() {
    if (_nameFilterTimer) { clearTimeout(_nameFilterTimer); _nameFilterTimer = null }
  }

  function resetFilterInputs() {
    var el
    el = document.getElementById('filterName'); if (el) el.value = ''
    el = document.getElementById('filterCmMin'); if (el) el.value = ''
    el = document.getElementById('filterCmMax'); if (el) el.value = ''
    el = document.getElementById('filterGroup'); if (el) el.value = ''
    el = document.getElementById('filterStarred'); if (el) el.checked = false
    el = document.getElementById('filterHideLimited'); if (el) el.checked = false
    el = document.getElementById('filterSide'); if (el) el.value = ''
  }

  // Reset every list filter. Used by the Clear filters link, the map's Reset
  // view button, and when entering the map so it starts from the full profile.
  function clearFilters() {
    cancelNameFilterInput()
    resetFilterInputs()
    _cachedJourneyOpts = null
    _cachedSubjourneyOpts = {}
    readFilters()
    s.filters.journeys = [{ journey: '', subjourney: '' }]
    s.filters.journeyOnly = false
    s.filters.subjourneyOnly = false
    s.filters.regions = [{ region: '', pctMin: null, pctMax: null }]
    s.journeySearch = ''
    s.subjourneySearch = ''
    s.regionSearch = ''
    s.mapSelection = null
    s.currentPage = 1
    m.redraw()
  }

  var App = {
    oninit: function () {
      document.getElementById('exportBtn').addEventListener('click', function () {
        if (typeof DB === 'undefined' || !DB.exportDatabase) return
        setState({ modal: { icon: '<div class="spinner-ring" style="margin:0 auto;width:28px;height:28px;border-width:3px"></div>', title: 'Exporting your data', text: 'Preparing your database...' } })
        DB.exportDatabase().then(function (count) {
          setState({ modal: { icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.5 2.5L16 9"/></svg>', title: 'Export complete', text: 'Saved ' + count + ' profile(s) to your selected file.', cancelText: 'OK' } })
        }).catch(function (err) {
          if (err && err.name === 'AbortError') { setState({ modal: null }); return }
          setState({ modal: { icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>', title: 'Export failed', text: 'Could not export your database. ' + (err && err.message || String(err)), cancelText: 'OK' } })
        })
      })
      document.getElementById('importBtn').addEventListener('click', function () { document.getElementById('importFileInput').click() })
      document.getElementById('importFileInput').addEventListener('change', function (e) {
        var file = e.target.files[0]
        if (!file || !file.name.endsWith('.json')) { e.target.value = ''; return }
        if (typeof DB === 'undefined') return
        DB.countExport(file).then(function (total) {
          s.modal = {
            icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
            title: 'Import database?',
            text: 'Restore ' + total + ' profile(s) from this file? Existing data will be overwritten.',
            confirmText: 'Import',
            cancelText: 'Cancel',
            onConfirm: function () {
              setState({ modal: { icon: '<div class="spinner-ring" style="margin:0 auto;width:28px;height:28px;border-width:3px"></div>', title: 'Importing your data', text: 'Restoring your database...' } })
              DB.importDatabase(file).then(function (count) {
                setState({ modal: { icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.5 2.5L16 9"/></svg>', title: 'Import complete', text: 'Restored ' + count + ' profile(s) from your file.', cancelText: 'OK' } })
                fetchTests()
              }).catch(function (err) {
                setState({ modal: { icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>', title: 'Import failed', text: 'Could not import your database. ' + (err && err.message || String(err)), cancelText: 'OK' } })
              })
            }
          }
          m.redraw()
        }).catch(function (err) {
          s.modal = { icon: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>', title: 'Import failed', text: 'Could not read your database file. ' + (err && err.message || String(err)), cancelText: 'OK' }
          m.redraw()
        })
        e.target.value = ''
      })
      document.getElementById('hideNamesToggle').addEventListener('change', function () {
        setState({ hideNames: this.checked })
        m.redraw()
      })
      document.getElementById('hideRangesToggle').addEventListener('change', function () {
        setState({ hideRanges: this.checked })
        m.redraw()
      })
      document.addEventListener('mf-share', function () {
        if (typeof AncestryShare === 'undefined') return
        AncestryShare.startShare({ setModal: function (mo) { setState({ modal: mo }) } })
      })
      // Roll the version forward to 2026 the moment it goes live
      // (Oct 8, 2026 11:30 AM ET) and dismiss the update banner.
      if (Date.now() < REGIONS_SWITCH_TIME) {
        var switchTimer = setInterval(function () {
          if (Date.now() < REGIONS_SWITCH_TIME) return
          if (s.ethnicityVersion !== '2026') {
            s.ethnicityVersion = '2026'
            s.regionsVersion = null
            loadRegionMap()
          }
          if (!s.bannerDismissed) s.bannerDismissed = true
          clearInterval(switchTimer)
          m.redraw()
        }, 30000)
      }
      Promise.all([loadRegionMap(), loadJourneyNameMap()]).then(fetchTests)
      if (typeof Changelog !== 'undefined') Changelog.check().then(function (modal) { if (modal) setState({ modal: modal }) })
    },
    view: function () {
      return [m(UpdateBanner), m(KitSelector), m(MatchList), m(Modal)]
    }
  }

  var UpdateBanner = {
    view: function () {
      if (s.bannerDismissed) return null
      if (Date.now() >= REGIONS_SWITCH_TIME) return null
      var current = s.ethnicityVersion || '2025'
      var next = String(Number(current) + 1)
      return m('.update-banner', [
        m('.update-banner-icon', m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>')),
        m('.update-banner-text', [
          'This build uses Ancestry\u2019s ',
          m('strong', current),
          ' ethnicity regions. The ',
          m('strong', next),
          ' update is coming soon, and we\u2019ll update when it\u2019s available.'
        ]),
        m('button.update-banner-dismiss', {
          title: 'Dismiss',
          onclick: function () {
            s.bannerDismissed = true
            m.redraw()
          }
        }, '\u00D7')
      ])
    }
  }

  var Modal = {
    view: function () {
      if (!s.modal) return null
      return m('.modal-overlay', { onclick: function (e) { if (!s.modal.blocking && e.target === e.currentTarget) { s.modal = null; m.redraw() } } }, [
        m('.modal', { class: s.modal.className || '' }, [
          s.modal.icon ? m('.modal-icon', m.trust(s.modal.icon)) : null,
          s.modal.title ? m('.modal-title', s.modal.title) : null,
          s.modal.text ? m('.modal-text', s.modal.text) : null,
          s.modal.body ? m('.modal-body', (typeof s.modal.body === 'function' ? s.modal.body() : s.modal.body)) : null,
          m('.modal-actions', [
            s.modal.cancelText ? m('button.modal-btn.modal-cancel', { onclick: function () { s.modal = null; m.redraw() } }, s.modal.cancelText) : null,
            s.modal.confirmText ? m('button.modal-btn.modal-confirm', { onclick: function () { var cb = s.modal.onConfirm; s.modal = null; m.redraw(); if (cb) cb() } }, s.modal.confirmText) : null,
          ])
        ])
      ])
    }
  }

  var VersionSelector = {
    view: function () {
      if (!s.selectedGuid || !s.sessionMatches) return null
      return m('.filter-row', { style: { marginTop: '16px' } }, [
        m('span.filter-group', [
          'Version ',
          m('select#filterRegionVersion.filter-select', {
            style: { width: '100px' },
            value: s.regionsVersion || '',
            onchange: function (e) { s.regionsVersion = e.target.value || null; _cachedRegionOpts = null; s.currentPage = 1; m.redraw() }
          }, [
            syncRegionVersions().map(function (v) { return m('option', { value: v }, v) })
          ])
        ])
      ])
    }
  }

  var KitSelector = {
    view: function () {
      if (s.testsLoading) return m('.spinner', [m('.spinner-ring'), m('.spinner-text', 'Loading...')])
      if (s.tests.length === 0 && s.statusMsg) return m('.error', renderMsg(s.statusMsg))
      if (s.tests.length === 0) return m('.empty', 'No tests found')
      var stateBadge = fetchStateBadgeText()
      return [
        m('.label', [
          'Select a profile',
          s.matchCount ? m('.badge', [
            m.trust('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="16" height="16" fill="none"><circle cx="10" cy="9" r="3.5" stroke="#94a3b8" stroke-width="2"/><circle cx="18" cy="9" r="3.5" stroke="#94a3b8" stroke-width="2"/><path d="M4 23c0-4 2-6.5 6-6.5s6 2.5 6 6.5" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/><path d="M14 23c0-4 2-6.5 6-6.5s6 2.5 6 6.5" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/></svg>'),
            m('span.count', s.matchCount.count ? s.matchCount.count.toLocaleString() : '?'),
            ' MATCHES'
          ]) : null,
          s.matchCount && s.matchCount.error ? m('.badge', { style: { color: '#f87171' } }, linkify(s.matchCount.error)) : null,
          s.matchCountLoading ? m('.badge', m('.spinner-ring', { style: { width: '12px', height: '12px', borderWidth: '2px', display: 'inline-block', verticalAlign: 'middle' } })) : null,
          stateBadge ? m('.badge#fetchStateBadge', stateBadge) : null
        ]),
        m('.select-row', [
          m('select#testSelect', {
            value: s.selectedGuid,
            onchange: function (e) { onKitSelect(e.target.value) }
          }, [
            m('option', { value: '' }, 'Choose a profile...'),
            s.tests.map(function (t, i) {
              var name = t.subjectName || t.displayName || t.name || 'Kit ' + (i + 1)
              var guid = t.testGuid || t.testId || t.guid || t.id || ''
              return m('option', { value: guid }, name)
            })
          ]),
          s.selectedGuid ? m('button.clear-btn#clearKitBtn', {
            title: 'Clear profile data',
            onclick: function () {
              var versions = getDataVersions()
              if (versions.length > 1) {
                var cv = String(s.regionsVersion || s.ethnicityVersion)
                if (versions.indexOf(cv) === -1) cv = versions[0]
                var others = versions.filter(function (x) { return x !== cv })
                s.modal = {
                  icon: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
                  title: 'Clear ' + cv + ' data?',
                  text: 'This will remove the ' + cv + ' region data for this profile. Your ' + others.join(', ') + ' data and all matches, journeys, and tags will be kept.',
                  confirmText: 'Clear ' + cv,
                  cancelText: 'Cancel',
                  onConfirm: function () { clearVersionData(s.selectedGuid, cv) }
                }
                m.redraw()
                return
              }
              s.modal = {
                icon: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
                title: 'Clear profile data?',
                text: 'This will remove all matches, regions, and journeys for this profile from local storage.',
                confirmText: 'Clear',
                cancelText: 'Cancel',
                onConfirm: function () {
                  DB.deleteSession(s.selectedGuid).then(function () { return DB.deleteFetchState(s.selectedGuid) }).then(function () {
                    s.matchListData = null
                    s.sessionMatches = null
                    s.profileData = {}
                    s.batchEthnicityData = {}
                    s.batchCommunitiesData = {}
                    s.filters.regions = []
                    s.fetchStateBadge = ''
                    s.showFetchOptions = false
                    s.currentPage = 1
                    _cachedJourneyOpts = null
                    _cachedSubjourneyOpts = {}
                    setState({ matchListData: null, sessionMatches: null, profileData: {}, batchEthnicityData: {}, batchCommunitiesData: {}, filters: { name: '', cmMin: null, cmMax: null, journeys: [{ journey: '', subjourney: '' }], journeyOnly: false, subjourneyOnly: false, regions: [{ region: '', pctMin: null, pctMax: null }], group: '', starredOnly: false, hideLimited: false, side: '' }, journeySearch: '', subjourneySearch: '', regionSearch: '', fetchStateBadge: '', showFetchOptions: false, fetchComplete: false, buttonLabel: null, currentPage: 1, statusMsg: '' })
                  })
                }
              }
              m.redraw()
            }
          }, m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>')) : null
        ]),
        s.showEthnicGroups ? null : m(VersionSelector),
        m(FilterBar),
        m('#fetchGroup', s.selectedGuid && !s.isFetching && !s.fetchComplete && !s.profileLoading && isActiveVersion() ? [
          !s.buttonLabel ? m('.fetch-toggle', {
            onclick: function () { setState({ showFetchOptions: !s.showFetchOptions, mode: s.showFetchOptions ? 'all' : s.mode }) }
          }, [
            m('span.fetch-arrow', { style: { transform: s.showFetchOptions ? 'rotate(90deg)' : '' } }, '\u25B6'),
            ' Fetch options'
          ]) : null,
          s.showFetchOptions ? m('#fetchOptions', [
            m('.mode-toggle', [
              m('button.mode-btn', { class: s.mode === 'count' ? 'active' : '', 'data-mode': 'count', onclick: function () { setState({ mode: 'count' }) } }, 'Count'),
              m('button.mode-btn', { class: s.mode === 'cmRange' ? 'active' : '', 'data-mode': 'cmRange', onclick: function () { setState({ mode: 'cmRange' }) } }, 'cM Range'),
            ]),
            m('.fetch-row#countModeRow', { style: { display: s.mode === 'count' ? '' : 'none' } }, [
              m('label.input-label', ['Matches ', m('input#matchCountInput.count-input', { type: 'number', value: s.desiredCount, min: 1, step: '1', oninput: function (e) { s.desiredCount = e.target.value }, onblur: function (e) { var v = parseInt(e.target.value, 10); if (e.target.value && !isNaN(v)) { var max = s.matchCount && s.matchCount.count; var clamped = max ? Math.max(1, Math.min(max, v)) : Math.max(1, v); e.target.value = clamped; s.desiredCount = String(clamped) } } })])
            ]),
            m('.fetch-row#cmRangeModeRow', { style: { display: s.mode === 'cmRange' ? '' : 'none' } }, [
              m('label.input-label', ['Min ', m('input#cmRangeMin.count-input', { type: 'number', placeholder: '6', min: 6, value: s.cmRangeMin, oninput: function (e) { s.cmRangeMin = e.target.value }, onblur: function (e) { var v = parseFloat(e.target.value); if (e.target.value && !isNaN(v)) { var clamped = Math.max(6, Math.min(3490, v)); e.target.value = clamped; s.cmRangeMin = String(clamped) } } })]),
              m('label.input-label', ['Max ', m('input#cmRangeMax.count-input', { type: 'number', placeholder: '3490', max: 3490, value: s.cmRangeMax, oninput: function (e) { s.cmRangeMax = e.target.value }, onblur: function (e) { var v = parseFloat(e.target.value); if (e.target.value && !isNaN(v)) { var clamped = Math.max(6, Math.min(3490, v)); e.target.value = clamped; s.cmRangeMax = String(clamped) } } })]),
            ]),
          ]) : null,
          m('button.btn.fetch-list-btn#fetchListBtn', {
            disabled: s.isFetching || (s.mode === 'count' && !s.desiredCount) || (s.mode === 'cmRange' && (!s.cmRangeMin || !s.cmRangeMax)),
            onclick: function () {
              if (s.isFetching) return
              s.isFetching = true
              s.statusMsg = ''
              m.redraw()
              if (s.mode === 'cmRange') {
                var min = Math.max(6, parseFloat(s.cmRangeMin) || 0)
                var max = Math.min(3490, parseFloat(s.cmRangeMax) || 0)
                if (min && max && min <= max) { s.cmRangeMin = String(min); s.cmRangeMax = String(max); fetchMatchList(s.selectedGuid, 'cmRange', { range: min + '-' + max }) }
                else { s.isFetching = false; s.statusMsg = 'Enter Min (6\u20133490) and Max (\u2265Min)'; m.redraw() }
              } else if (s.mode === 'all') {
                fetchMatchList(s.selectedGuid, 'all', {})
              } else {
                var count = Math.max(1, parseInt(s.desiredCount, 10) || 1)
                var maxCount = s.matchCount && s.matchCount.count
                if (maxCount) count = Math.min(maxCount, count)
                s.desiredCount = String(count)
                fetchMatchList(s.selectedGuid, 'count', { desiredCount: count })
              }
            }
          }, s.isFetching ? [m('.spinner-ring', { style: { width: '16px', height: '16px', borderWidth: '2px' } }), ' Fetching...'] : [m.trust('<span>&#x25B6;</span>'), ' ' + (s.buttonLabel || 'Fetch')]),
        ] : null),
        s.fetchMsg ? m('#fetchStatus', { style: { textAlign: 'center', padding: '6px 0' } }, [
          m('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' } }, [
            m.trust('<svg class="helix-svg" viewBox="0 0 18 18" width="18" height="18"><g><animateTransform attributeName="transform" type="rotate" from="0 9 9" to="360 9 9" dur="2s" repeatCount="indefinite"/><path d="M2,4 C4,1 7,1 9,4 C11,7 14,7 16,4" stroke="#3b82f6" stroke-width="1.5" fill="none" stroke-linecap="round"/><path d="M2,14 C4,17 7,17 9,14 C11,11 14,11 16,14" stroke="#60a5fa" stroke-width="1.5" fill="none" stroke-linecap="round" opacity=".6"/><line x1="2" y1="4" x2="2" y2="14" stroke="#60a5fa" stroke-width=".7" opacity=".35"/><line x1="5.5" y1="2.5" x2="5.5" y2="15.5" stroke="#60a5fa" stroke-width=".7" opacity=".35"/><line x1="9" y1="4" x2="9" y2="14" stroke="#60a5fa" stroke-width=".7" opacity=".35"/><line x1="12.5" y1="5.5" x2="12.5" y2="12.5" stroke="#60a5fa" stroke-width=".7" opacity=".35"/><line x1="16" y1="4" x2="16" y2="14" stroke="#60a5fa" stroke-width=".7" opacity=".35"/></g></svg>'),
            m('span#fetchMsg', { style: { fontSize: '12px', color: '#94a3b8' } }, s.fetchMsg),
            s.fetchPct ? m('span#fetchPct', { style: { fontSize: '12px', fontWeight: '700', color: '#e2e8f0' } }) : null
          ]),
          m('#fetchBarWrap', { style: { height: '4px', background: '#0f1724', borderRadius: '4px', overflow: 'hidden', marginTop: '6px', maxWidth: '300px', marginLeft: 'auto', marginRight: 'auto' } }, [
            m('#fetchBarFill', { style: { height: '100%', width: s.fetchProgress + '%', borderRadius: '4px', transition: 'width .3s, background .3s' } })
          ])
        ]) : null,
        s.fetchComplete && s.mode === 'all' && s.selectedGuid && !s.isFetching && !s.profileLoading && isActiveVersion() ? m('button.btn.fetch-list-btn', {
          onclick: function () { checkForNewMatches(s.selectedGuid) }
        }, [m.trust('<span>&#x21BB;</span>'), ' Check for new matches']) : null,
        s.statusMsg ? m('.status-msg', renderMsg(s.statusMsg)) : null
      ]
    }
  }

  var FilterBar = {
    view: function () {
      var list = s.matchListData && s.matchListData.matchList
      if (!list) return null
      // Nothing to filter when the selected version has no data yet (the fetch
      // controls take over there). While fetching we keep it so filters remain
      // available as the active version streams in.
      if (!s.isFetching && s.sessionMatches && !hasVersionData(s.sessionMatches, s.regionsVersion || s.ethnicityVersion)) return null
      return m('#filterBar', [
        m('.filter-toggle#filterToggle', {
          onclick: function () {
            s.showFilterBody = !s.showFilterBody
            var arrow = document.getElementById('filterArrow')
            if (arrow) arrow.classList.toggle('open')
          }
        }, [
          m('span#filterArrow', { style: { fontSize: '10px', transition: 'transform .2s' } }, '\u25B6'),
          ' Filtering Options'
        ]),
        m('#filterBody', { style: { display: s.showFilterBody ? '' : 'none' } }, [
          m('.filter-row', [
            m('label.filter-group', ['Name ',         m('input#filterName.filter-input', { type: 'text', placeholder: 'Filter by name', oninput: onNameFilterInput })]),
            m('label.filter-group', [
              'cM ',
              m('input#filterCmMin.filter-input.filter-cm', { type: 'number', placeholder: 'min of 6', min: 6, oninput: scheduleFilterChange, onblur: function () { var v = parseFloat(this.value); if (this.value && !isNaN(v)) { var clamped = Math.max(6, Math.min(3490, v)); this.value = clamped; applyFilterChange(); m.redraw() } } }),
              m('span.filter-sep', '\u2013'),
              m('input#filterCmMax.filter-input.filter-cm', { type: 'number', placeholder: 'max of 3490', max: 3490, oninput: scheduleFilterChange, onblur: function () { var v = parseFloat(this.value); if (this.value && !isNaN(v)) { var clamped = Math.max(6, Math.min(3490, v)); this.value = clamped; applyFilterChange(); m.redraw() } } })
            ]),
            m('span.filter-group', [
              'Side ',
              m('select#filterSide.filter-select', { value: s.filters.side, onchange: function (e) { s.filters.side = e.target.value; applyFilterChange(); m.redraw() } }, [
                m('option', { value: '' }, 'All'),
                m('option', { value: 'paternal' }, 'Paternal side'),
                m('option', { value: 'maternal' }, 'Maternal side'),
                m('option', { value: 'both' }, 'Both sides'),
                m('option', { value: 'unassigned' }, 'Unassigned')
              ])
            ])
          ]),
          m('.filter-row', [
            m('span.filter-group.journey-group', [
              m('span.journey-head', [
                'Journey ',
                m('input.filter-input', {
                  type: 'text', placeholder: 'Filter by journey', value: s.journeySearch,
                  style: { width: '170px' },
                  oninput: function (e) { s.journeySearch = e.target.value; m.redraw() }
                }),
                countSelectedJourneys() ? m('label.filter-check', {
                  title: 'Excludes matches that also belong to another journey.'
                }, [
                  m('input#filterJourneyOnly', { type: 'checkbox', checked: s.filters.journeyOnly, onchange: function (e) { s.filters.journeyOnly = e.target.checked; applyFilterChange(); m.redraw() } }),
                  m('span.check-mark'),
                  countSelectedJourneys() > 1 ? ' Only these journeys' : ' Only this journey'
                ]) : null,
                anyJourneyHasSubs() ? m('input.filter-input', {
                  type: 'text', placeholder: 'Filter by subjourney', value: s.subjourneySearch,
                  style: { width: '170px' },
                  oninput: function (e) { s.subjourneySearch = e.target.value; m.redraw() }
                }) : null,
                countSelectedSubjourneys() ? m('label.filter-check', {
                  title: 'Excludes matches that also belong to another subjourney.'
                }, [
                  m('input#filterSubjourneyOnly', { type: 'checkbox', checked: s.filters.subjourneyOnly, onchange: function (e) { s.filters.subjourneyOnly = e.target.checked; applyFilterChange(); m.redraw() } }),
                  m('span.check-mark'),
                  countSelectedSubjourneys() > 1 ? ' Only these subjourneys' : ' Only this subjourney'
                ]) : null
              ]),
              m('span#journeyFilters', renderJourneyFilterRows())
            ]),
            m('span.filter-group', [
              'Region ',
              m('input.filter-input', {
                type: 'text', placeholder: 'Filter by region', value: s.regionSearch,
                style: { width: '110px' },
                oninput: function (e) { s.regionSearch = e.target.value; m.redraw() }
              }),
              m('span#regionFilters', renderRegionFilterRows()),
              m('button#addRegionRow.topbar-btn', {
                style: { fontSize: '14px', padding: '2px 10px' },
                onclick: function () {
                  s.filters.regions.push({ region: '', pctMin: null, pctMax: null })
                  m.redraw()
                }
              }, '+')
            ]),
            m('span.filter-group', [
              'Group ',
              m('select#filterGroup.filter-select', { value: s.filters.group, onchange: function (e) { s.filters.group = e.target.value; applyFilterChange(); m.redraw() } }, [
                getGroupOptions().map(function (o) { return m('option', { value: o.value }, o.label) })
              ]),
              m('label.filter-check', [
                m('input#filterStarred', { type: 'checkbox', onchange: function () { applyFilterChange(); m.redraw() } }),
                m('span.check-mark'),
                m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="#facc15" stroke="#facc15" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom:-1px"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>'),
                ' Starred matches'
              ]),
              m('label.filter-check', {
                title: 'Hides matches where Ancestry only shows the regions and journeys you have in common.'
              }, [
                m('input#filterHideLimited', { type: 'checkbox', checked: s.filters.hideLimited, onchange: function () { applyFilterChange(); m.redraw() } }),
                m('span.check-mark'),
                ' Hide limited data'
              ])
            ]),
            m('span#filterReset.filter-clear', {
              onclick: function () {
                clearFilters()
              }
            }, 'Clear filters')
          ])
        ])
      ])
    }
  }

  function renderJourneyFilterRows() {
    var rows = s.filters.journeys && s.filters.journeys.length ? s.filters.journeys : [{ journey: '', subjourney: '' }]
    return rows.map(function (f, idx) {
      var addBtn = idx === rows.length - 1 ? m('button#addJourneyRow.topbar-btn', {
        style: { fontSize: '14px', padding: '2px 8px' },
        onclick: function () {
          s.filters.journeys.push({ journey: '', subjourney: '' })
          m.redraw()
        }
      }, '+') : null
      var hasSubs = hasSubsForJourney(f.journey)
      return m('span.journey-row', { key: idx, 'data-idx': idx }, [
        m('select.journey-select.filter-select', {
          'data-idx': idx,
          value: f.journey,
          onfocus: function () { _filterSelectFocused = true },
          onblur: function () { _filterSelectFocused = false; m.redraw() },
          onupdate: function (vnode) { var want = vnode.attrs.value == null ? '' : String(vnode.attrs.value); if (vnode.dom.value !== want) vnode.dom.value = want },
          onchange: function (e) {
            s.filters.journeys[idx] = s.filters.journeys[idx] || { journey: '', subjourney: '' }
            s.filters.journeys[idx].journey = e.target.value
            s.filters.journeys[idx].subjourney = ''
            applyFilterChange()
            m.redraw()
          }
        }, filterSelectOptions(getJourneyOptions(), s.journeySearch, f.journey).map(function (o) { return m('option', { value: o.value }, o.label) })),
        hasSubs ? m('select.subjourney-select.filter-select', {
          'data-idx': idx,
          value: f.subjourney,
          onfocus: function () { _filterSelectFocused = true },
          onblur: function () { _filterSelectFocused = false; m.redraw() },
          onupdate: function (vnode) { var want = vnode.attrs.value == null ? '' : String(vnode.attrs.value); if (vnode.dom.value !== want) vnode.dom.value = want },
          onchange: function (e) {
            s.filters.journeys[idx] = s.filters.journeys[idx] || { journey: '', subjourney: '' }
            s.filters.journeys[idx].subjourney = e.target.value
            applyFilterChange()
            m.redraw()
          }
        }, filterSelectOptions(getSubjourneyOptions(f.journey), s.subjourneySearch, f.subjourney).map(function (o) { return m('option', { value: o.value }, o.label) })) : null,
        m('button.journey-remove.topbar-btn', {
          'data-idx': idx,
          style: { fontSize: '14px', padding: '2px 8px', display: rows.length === 1 ? 'none' : '' },
          onclick: function () {
            s.filters.journeys.splice(idx, 1)
            s.currentPage = 1
            m.redraw()
          }
        }, '\u2212'),
        addBtn
      ])
    })
  }

  function renderRegionFilterRows() {
    var filters = s.filters.regions && s.filters.regions.length ? s.filters.regions : [{ region: '', pctMin: null, pctMax: null }]
    return filters.map(function (f, idx) {
      return m('span.region-row', { key: idx, 'data-idx': idx }, [
        m('select.region-select', {
          'data-idx': idx,
          value: f.region,
          onfocus: function () { _filterSelectFocused = true },
          onblur: function () { _filterSelectFocused = false; m.redraw() },
          // Options are filtered by the search box; Mithril applies the value
          // before updating the <option> children, so re-apply it afterwards to
          // keep the visible selection in sync with the filter state.
          onupdate: function (vnode) { var want = vnode.attrs.value == null ? '' : String(vnode.attrs.value); if (vnode.dom.value !== want) vnode.dom.value = want },
          onchange: function (e) {
            s.filters.regions[idx] = s.filters.regions[idx] || { region: '', pctMin: null, pctMax: null }
            s.filters.regions[idx].region = e.target.value
            applyFilterChange()
            m.redraw()
          }
        }, filterRegionOptions(getRegionOptions(), s.regionSearch, f.region).map(function (o) { return m('option', { value: o.value }, o.label) })),
        m('span.filter-sep', { style: { margin: '0 2px' } }, '%'),
        m('input.region-pct-min.filter-input.filter-cm', {
          type: 'number', placeholder: '0', min: 0,
          value: f.pctMin != null ? f.pctMin : '',
          oninput: function (e) {
            s.filters.regions[idx] = s.filters.regions[idx] || { region: '', pctMin: null, pctMax: null }
            var v = parseFloat(e.target.value)
            s.filters.regions[idx].pctMin = isNaN(v) ? null : v
            scheduleFilterChange()
          },
          onblur: function () {
            var v = parseFloat(this.value)
            if (!isNaN(v)) { var clamped = Math.max(0, v); this.value = clamped; s.filters.regions[idx].pctMin = clamped; applyFilterChange(); m.redraw() }
          }
        }),
        m('span.filter-sep', '\u2013'),
        m('input.region-pct-max.filter-input.filter-cm', {
          type: 'number', placeholder: '100', max: 100,
          title: 'Set the max to 0 to show matches that do NOT have this region.',
          value: f.pctMax != null ? f.pctMax : '',
          oninput: function (e) {
            s.filters.regions[idx] = s.filters.regions[idx] || { region: '', pctMin: null, pctMax: null }
            var v = parseFloat(e.target.value)
            s.filters.regions[idx].pctMax = isNaN(v) ? null : v
            scheduleFilterChange()
          },
          onblur: function () {
            var v = parseFloat(this.value)
            if (!isNaN(v)) { var clamped = Math.min(100, Math.max(0, v)); this.value = clamped; s.filters.regions[idx].pctMax = clamped; applyFilterChange(); m.redraw() }
          }
        }),
        m('button.region-remove.topbar-btn', {
          'data-idx': idx,
          style: { fontSize: '14px', padding: '2px 8px', display: filters.length === 1 ? 'none' : '' },
          onclick: function () {
            s.filters.regions.splice(idx, 1)
            s.currentPage = 1
            m.redraw()
          }
        }, '\u2212')
      ])
    })
  }

  function sortMatches(a, b) {
    if (s.sortBy === 'cm') return (b.relationship && b.relationship.sharedCentimorgans || 0) - (a.relationship && a.relationship.sharedCentimorgans || 0)
    return (b.createdDate || 0) - (a.createdDate || 0)
  }

  // Merge two already-sorted arrays. Used while a fetch appends matches: the
  // new page is sorted on its own and merged in, instead of re-sorting the
  // entire 200k+ list on every page.
  function mergeSorted(a, b, cmp) {
    var out = new Array(a.length + b.length)
    var i = 0, j = 0, k = 0
    while (i < a.length && j < b.length) {
      if (cmp(a[i], b[j]) <= 0) out[k++] = a[i++]
      else out[k++] = b[j++]
    }
    while (i < a.length) out[k++] = a[i++]
    while (j < b.length) out[k++] = b[j++]
    return out
  }

  // Apply a journey/subjourney filter and return to the card list. Filter
  // values are IDs, so duplicate display names can't conflate different areas.
  // The map counts matches that include a subjourney, so we deliberately do not
  // force "Only this subjourney" here; that stays a manual, stricter option.
  function applyJourneyFilter(journeyId, subId) {
    if (!journeyId) return
    refreshJourneyOptions()
    refreshSubjourneyOptions(journeyId)
    s.filters.journeys = [{ journey: journeyId, subjourney: subId || '' }]
    s.filters.journeyOnly = !!s.mapSingleOnly
    s.filters.subjourneyOnly = false
    s.journeySearch = ''
    s.subjourneySearch = ''
    s.showFilterBody = true
    s.showMap = false
    s.mapSelection = null
    applyFilterChange()
    m.redraw()
  }

  // Turn a journey clicked on the map into the equivalent journey filter, then
  // return to the card list so the user immediately sees those matches.
  function pickJourneyFromMap(item) {
    if (!item || !item.id) return
    applyJourneyFilter(item.parentId || item.id, item.parentId ? item.id : '')
  }

  function computeFilterKey(list) {
    readFilters()
    var f = s.filters
    var rk = ''
    // Include 0 explicitly: a 0% bound is a real filter ("must not have this
    // region"), so it can't share a cache key with an empty bound.
    if (s._activeRegionFilters) for (var i = 0; i < s._activeRegionFilters.length; i++) rk += '|' + s._activeRegionFilters[i].region + '|' + (s._activeRegionFilters[i].pctMin == null ? '' : s._activeRegionFilters[i].pctMin) + '|' + (s._activeRegionFilters[i].pctMax == null ? '' : s._activeRegionFilters[i].pctMax)
    var jk = ''
    if (f.journeys) for (var i = 0; i < f.journeys.length; i++) jk += '|' + ((f.journeys[i] && f.journeys[i].journey)||'') + '|' + ((f.journeys[i] && f.journeys[i].subjourney)||'')
    jk += '|jo' + (f.journeyOnly?'1':'0') + '|so' + (f.subjourneyOnly?'1':'0')
    return s.sortBy + '|' + (list ? list.length : 0) + '|' + (f.name||'') + '|' + (f.cmMin||'') + '|' + (f.cmMax||'') + jk + '|' + (f.group||'') + '|' + (f.starredOnly?'1':'0') + '|' + (f.hideLimited?'1':'0') + '|' + (f.side||'') + rk + '|v' + _dataVersion + '|' + (s.regionsVersion || '')
  }

  var MatchList = {
    view: function () {
      var list = s.matchListData && s.matchListData.matchList
      if (!list) {
        if (s.profileLoading) return m('#matchListResult', m('.spinner', [m('.spinner-ring'), m('.spinner-text', 'Loading matches\u2026')]))
        return m('#matchListResult')
      }
      var v = String(s.regionsVersion || s.ethnicityVersion)
      // Nothing to show when the selected version has no data. While fetching
      // we always show the list so cards stream in as the active version is
      // populated.
      if (!s.isFetching && s.sessionMatches && !hasVersionData(s.sessionMatches, v) && !s.showEthnicGroups) return m('#matchListResult')
      if (s.canEdit === null) return m('.spinner', [m('.spinner-ring'), m('.spinner-text', 'Loading...')])
      var key = computeFilterKey(list)
      // Sorting is independent of the filters. Keep it in its own cache so
      // typing a name/cM filter only re-filters the already-sorted list
      // instead of re-sorting all 200k+ matches on every keystroke.
      var sortBaseKey = s.sortBy + '|v' + _dataVersion + '|' + (s.regionsVersion || s.ethnicityVersion || '') + '|' + (s.sessionMatches ? '1' : '0') + '|f' + (s.isFetching ? '1' : '0')
      var sortKey = sortBaseKey + '|' + (list ? list.length : 0)
      // During a fetch new matches are appended to the same list. Sort just
      // the new page and merge it into the existing sorted list so sorting
      // stays accurate without re-sorting everything for each page.
      var canMerge = _sortCache.baseKey === sortBaseKey && list === _sortCache.list &&
        list && list.length > _sortCache.length && _sortCache.sorted.length === _sortCache.length
      if (canMerge) {
        var added = list.slice(_sortCache.length)
        added.sort(sortMatches)
        _sortCache.sorted = mergeSorted(_sortCache.sorted, added, sortMatches)
        _sortCache.length = list.length
        _sortCache.key = sortKey
      } else if (sortKey !== _sortCache.key || list !== _sortCache.list) {
        _sortCache.key = sortKey
        _sortCache.baseKey = sortBaseKey
        _sortCache.list = list
        _sortCache.length = list ? list.length : 0
        // Scope the list to matches that actually have the selected version's
        // region data, so switching versions hides other-version matches. When
        // every match has that version's data (the common case) skip the pass.
        var needVersionFilter = !s.isFetching && s.sessionMatches && countMatchesForVersion(v) !== list.length
        var base = needVersionFilter
          ? list.filter(function (match) { return matchHasVersionData(match, v) })
          : list.slice()
        _sortCache.sorted = base.sort(sortMatches)
      }
      if (key !== _filterCache.key || _sortCache.sorted !== _filterCache.sorted) {
        _filterCache.key = key
        _filterCache.sorted = _sortCache.sorted
        var filterFn = buildMatchFilter()
        _filterCache.filtered = filterFn ? _sortCache.sorted.filter(filterFn) : _sortCache.sorted
      }
      var filtered = _filterCache.filtered
      var start = (s.currentPage - 1) * s.pageSize
      var end = Math.min(start + s.pageSize, filtered.length)
      var total = _sortCache.sorted.length
      var shown = filtered.length
      var page = filtered.slice(start, end)
      var totalPages = Math.max(1, Math.ceil(filtered.length / s.pageSize))
      if (s.currentPage > totalPages) s.currentPage = totalPages
      var showingMap = !!s.showMap && typeof AncestryMatchesMap !== 'undefined'
      var showingEthnicGroups = !!s.showEthnicGroups && typeof AncestryEthnicGroups !== 'undefined'
      var cards = (showingMap || showingEthnicGroups) ? [] : page.map(function (match) { return m(MatchCard, { match: match, guid: s.selectedGuid }) })
      var body
      if (showingMap) {
        body = [m(AncestryMatchesMap.View, {
          matches: filtered,
          getJourneys: function (sampleId) {
            var sm = s.sessionMatches && s.sessionMatches[sampleId]
            return sm && sm.journeys
          },
          nameFor: function (id) { return s.journeyNameMap && s.journeyNameMap[id] },
          singleOnly: s.mapSingleOnly,
          onSingleOnlyChange: function (v) { setState({ mapSingleOnly: v }) },
          onResetView: function () { clearFilters() },
          onSelectionChange: function (sel) { s.mapSelection = sel },
          onPick: pickJourneyFromMap
        })]
      } else if (showingEthnicGroups) {
        body = [m(AncestryEthnicGroups.View, {
          matches: filtered,
          sessionMatches: s.sessionMatches,
          profileData: s.profileData,
          hideNames: s.hideNames,
          hideRanges: s.hideRanges,
          dataVersion: _dataVersion,
          version: String(s.regionsVersion || s.ethnicityVersion || '2026'),
          versions: getRegionVersions(),
          regionMap: s.regionMap,
          regionMapVersion: String(s.ethnicityVersion || ''),
          onVersionChange: function (v) {
            s.regionsVersion = v || null
            _cachedRegionOpts = null
            s.currentPage = 1
            m.redraw()
          },
          onOpen: function (match) {
            if (!s.selectedGuid || !match || !match.sampleId) return
            var sm = s.sessionMatches && s.sessionMatches[match.sampleId]
            window.open('match.html?guid=' + s.selectedGuid + '&sampleId=' + match.sampleId + (s.hideNames ? '&hideNames=1' : '') + (s.hideRanges ? '' : '&hideRanges=0') + '&canEdit=' + (s.canEdit ? '1' : '0') + '&version=' + (getCurrentVersion(sm) || '2025'), '_blank')
          }
        })]
      } else {
        body = [
          shown < total ? m('.match-count', ['Showing ', m('strong', shown), ' of ', m('strong', total), ' matches']) : null,
          m('.cards', cards),
          totalPages > 1 ? m(Pagination, { currentPage: s.currentPage, totalPages: totalPages }) : null
        ]
      }
      return m('#matchListResult', [
        m('.sort-bar', [
          showingMap ? [
            m('label.filter-check', [
              m('input', {
                type: 'checkbox',
                checked: s.mapSingleOnly,
                onchange: function (e) { setState({ mapSingleOnly: e.target.checked }) }
              }),
              m('span.check-mark'),
              ' Single-journey matches only'
            ])
          ] : showingEthnicGroups ? [] : [
            m('span.sort-label', 'Sort by:'),
            m('button.sort-btn' + (s.sortBy === 'cm' ? '.active' : ''), { onclick: function () { setState({ sortBy: 'cm', currentPage: 1 }) } }, 'Relationship'),
            m('button.sort-btn' + (s.sortBy === 'date' ? '.active' : ''), { onclick: function () { setState({ sortBy: 'date', currentPage: 1 }) } }, 'Date')
          ],
          m('.view-toggle', [
            m('button.view-btn' + (!showingMap && !showingEthnicGroups ? '.active' : ''), {
              title: 'Show matches as cards',
              onclick: function () {
                if (!showingMap && !showingEthnicGroups) return
                if (showingMap && s.mapSelection) {
                  applyJourneyFilter(s.mapSelection.journeyId, s.mapSelection.subId)
                  return
                }
                setState({ showMap: false, showEthnicGroups: false })
              }
            }, 'List'),
            m('button.view-btn' + (showingMap ? '.active' : ''), {
              title: 'Show these matches on a journey map',
              onclick: function () {
                if (showingMap) return
                clearFilters()
                setState({ showMap: true, showEthnicGroups: false })
              }
            }, 'Map'),
            m('button.view-btn' + (showingEthnicGroups ? '.active' : ''), {
              title: 'Show matches grouped by ethnic group',
              onclick: function () {
                if (showingEthnicGroups) return
                setState({ showMap: false, showEthnicGroups: true })
              }
            }, 'Ethnic Groups')
          ])
        ])
      ].concat(body))
    }
  }

  var MatchCard = {
    view: function (vnode) {
      var matchObj = vnode.attrs.match
      var guid = vnode.attrs.guid
      var p = s.profileData && s.profileData[matchObj.sampleId] || {}
      var date = new Date(matchObj.createdDate)
      var dateStr = (date.getMonth() + 1) + '/' + date.getDate() + '/' + date.getFullYear()
      var r = matchObj.relationship || {}
      var gc = 'gender-n'
      if (p.displayGender === 'M') gc = 'gender-m'
      else if (p.displayGender === 'F') gc = 'gender-f'
      var sm = s.sessionMatches && s.sessionMatches[matchObj.sampleId]
      var journeys = sm && sm.journeys
      var tags = sm && sm.tags
      var favorite = !!(tags && tags['2'] !== undefined)
      var clusterCode = matchObj.matchClusterCode || ''
      var sideLabel = null
      var sideClass = ''
      if (clusterCode === 'both') { sideLabel = 'Both sides'; sideClass = 'side-both' }
      else if (clusterCode === 'no_call') { sideLabel = 'Unassigned'; sideClass = 'side-unassigned' }
      else if (s.paternalCluster && clusterCode === s.paternalCluster) { sideLabel = 'Paternal side'; sideClass = 'side-paternal' }
      else if (s.paternalCluster && (clusterCode === 'p1' || clusterCode === 'p2')) { sideLabel = 'Maternal side'; sideClass = 'side-maternal' }
      var regs = sm ? getFilterRegions(sm) : null
      var limited = regionsAreLimited(regs)
      var tagLabels = []
      if (tags && s.customTags) {
        var seen = {}
        for (var tk in tags) {
          for (var ci = 0; ci < s.customTags.length; ci++) {
            if (String(s.customTags[ci].tagId) === tk) {
              var lbl = s.customTags[ci].label
              if (lbl && !seen[lbl]) { seen[lbl] = true; tagLabels.push(lbl) }
              break
            }
          }
        }
      }
      return m('.card.match-card', {
        'data-guid': guid,
        'data-sample': matchObj.sampleId,
        onclick: function () { if (guid && matchObj.sampleId) window.open('match.html?guid=' + guid + '&sampleId=' + matchObj.sampleId + (s.hideNames ? '&hideNames=1' : '') + (s.hideRanges ? '' : '&hideRanges=0') + '&canEdit=' + (s.canEdit ? '1' : '0') + '&version=' + (getCurrentVersion(sm) || '2025'), '_blank') }
      }, [
        m('.card-top', [
          p.photoUrl ? m('img.avatar', { src: p.photoUrl }) : m('.avatar.avatar-initials.' + gc, p.matchNameInitials || '?'),
          m('.card-name-wrap', [
            m('span.card-name', s.hideNames ? (p.matchNameInitials || '??') : (p.matchName || 'Unknown')),
            tagLabels.length > 0 ? tagLabels.map(function (l) { return m('span.tag-pill', l) }) : null
          ]),
          s.canEdit !== false ? m('button.star-btn' + (favorite ? '.active' : ''), {
            title: favorite ? 'Remove from starred matches' : 'Add to starred matches',
            onclick: function (e) {
              e.stopPropagation()
              e.preventDefault()
              if (!sm) return
              var willFav = !(sm.tags && sm.tags['2'] !== undefined)
              setMatchTag(guid, matchObj.sampleId, '2', willFav).then(function () {
                if (!sm.tags) sm.tags = {}
                if (willFav) sm.tags['2'] = null
                else delete sm.tags['2']
                if (typeof DB !== 'undefined' && DB.toggleFavorite) DB.toggleFavorite(guid, matchObj.sampleId, willFav)
                m.redraw()
              }).catch(function (err) {
                setState({ statusMsg: /Status 403/.test(err.message) ? 'You don\u2019t have permission to ' + (willFav ? 'add' : 'remove') + ' favorites for this match.' : 'Could not ' + (willFav ? 'add to' : 'remove from') + ' favorites: ' + friendlyError(err.message) })
              })
            }
          }, m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>')) : null,
        ]),
        m('.card-details', [
          buildRelText(r),
          sideLabel ? m('span.cluster-side-pill.' + sideClass, sideLabel) : null,
          limited ? m('span.limited-pill', { title: 'You can only see the portion of this match\u2019s ancestral regions and journeys that you have in common with them.' }, 'Limited Data') : null
        ]),
        journeys && journeys.length > 0 ? m('.journey-strip', renderJourneyPills(journeys)) : null
      ])
    }
  }

  function setMatchTag(guid, sampleId, tagId, add) {
    var url = add
      ? 'https://www.ancestry.com/discoveryui-matches/parents/list/api/tags/matches/update/' + guid + '/' + tagId
      : 'https://www.ancestry.com/discoveryui-matches/parents/list/api/tags/' + guid + '/' + tagId
    return apiFetch(url, {
      method: add ? 'POST' : 'DELETE', credentials: 'include', mode: 'cors',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ matchingSampleIds: [sampleId] })
    })
  }

  function buildRelText(r) {
    var parts = []
    if (r.sharedCentimorgans) parts.push(m('span', [m('span.num', r.sharedCentimorgans), ' cM']))
    if (r.sharedCentimorgans && r.numSharedSegments) parts.push(' across ')
    if (r.numSharedSegments) parts.push(m('span', [m('span.num', r.numSharedSegments), ' segments']))
    return parts.length ? m('.rel-text', parts) : null
  }

  function renderJourneyPills(journeys) {
    var sorted = journeys.slice().sort(function (a, b) { return (b.connectionPercent || 0) - (a.connectionPercent || 0) })
    var maxPills = 3
    var pills = sorted.slice(0, maxPills).map(function (j) {
      return m('span.journey-pill.' + (j.connection || '').toLowerCase(), [
        m('span.jp-name', (j.displayName || j.id || '') + ':'),
        m('span.jp-pct', (j.connectionPercent || '?') + '%')
      ])
    })
    if (sorted.length > maxPills) pills.push(m('span', { style: { fontSize: '10px', color: '#64748b', padding: '1px 4px' } }, '+' + (sorted.length - maxPills) + ' more'))
    return pills
  }

  async function onKitSelect(guid) {
    cancelNameFilterInput()
    if (_dataChangeTimer) { clearTimeout(_dataChangeTimer); _dataChangeTimer = null }
    s.selectedGuid = guid
    s.matchListData = null
    s.sessionMatches = null
    s.profileData = {}
    s.batchEthnicityData = {}
    s.batchCommunitiesData = {}
    s.fetchStateBadge = ''
    s.statusMsg = ''
    s.showMap = false
    s.mapSingleOnly = true
    s.mapSelection = null
    s.currentPage = 1
    s.filters = { name: '', cmMin: null, cmMax: null, journeys: [{ journey: '', subjourney: '' }], journeyOnly: false, subjourneyOnly: false, regions: [{ region: '', pctMin: null, pctMax: null }], group: '', starredOnly: false, hideLimited: false, side: '' }
    resetFilterInputs()
    s.buttonLabel = null
    s.fetchComplete = false
    s.canEdit = null
    s.customTags = null
    s.regionsVersion = null
    s.paternalCluster = ''
    s.profileLoading = !!guid
    _cachedRegionOpts = null
    _cachedJourneyOpts = null
    _cachedSubjourneyOpts = {}
    _regionOptState = null
    _journeyOptState = null
    _subjourneyOptState = null
    _regionOptsDirty = true
    _journeyOptsDirty = true
    _subjourneyOptsDirty = {}
    _filterSelectFocused = false
    _matchIndexCache = { list: null, length: -1, map: null }
    _sortCache = { key: '', baseKey: '', list: null, length: 0, sorted: [] }
    _filterCache = { key: '', sorted: null, filtered: [] }
    _matchSummaryCache = { sm: undefined, key: '', counts: {}, objectVersions: {}, hasAny: false }
    s.journeySearch = ''
    s.subjourneySearch = ''
    _cachedSubjourneyOpts = {}
    m.redraw()
    if (guid) {
      var session
      try {
        session = await DB.getSession(guid)
      } catch (err) {
        console.log('[MatchFetch] profile load error:', err)
        s.profileLoading = false
        s.statusMsg = 'Could not load this profile: ' + friendlyError(err && err.message || String(err))
        m.redraw()
        return
      }
      if (typeof DB !== 'undefined') DB.setProfileName(guid, currentTestName())
      // Load stored matches for ANY version so the Version dropdown stays
      // available, but only mark the profile as fetched for the active build
      // version (2026). When that version has no data the Fetch button shows
      // exactly as it did before, and the list stays empty until the user
      // switches the Version dropdown to a version that has data (e.g. 2025).
      var hasAnyData = session && session.matches && hasAnyVersionData(session.matches)
      if (hasAnyData) {
        s.sessionMatches = session.matches
        var matchList = []
        var sampleIds = Object.keys(session.matches)
        s.batchCommunitiesData = {}
        s.batchEthnicityData = {}
        s.profileData = {}
        for (var si = 0; si < sampleIds.length; si++) {
          var sid = sampleIds[si]
          var m2 = session.matches[sid]
          if (!m2) continue
          matchList.push({ sampleId: sid, relationship: m2.relationship || {}, createdDate: m2.createdDate || null, matchClusterCode: m2.matchClusterCode || null })
          s.profileData[sid] = { matchName: m2.matchName, matchNameInitials: m2.matchNameInitials, displayGender: m2.displayGender, photoUrl: m2.photoUrl }
          if (m2.journeys && m2.journeys.length > 0) {
            s.batchCommunitiesData[sid] = { branches: m2.journeys }
            resolveJourneyNames(s.batchCommunitiesData[sid].branches)
          }
          var curR2 = getCurrentRegions(m2)
          if (curR2 && curR2.length > 0) s.batchEthnicityData[sid] = { regions: curR2 }
        }
        if (matchList.length > 0) {
          s.matchListData = { matchList: matchList }
          setState({ sessionMatches: s.sessionMatches, matchListData: s.matchListData, batchCommunitiesData: s.batchCommunitiesData, batchEthnicityData: s.batchEthnicityData, profileData: s.profileData })
        }
      }
      if (session && session.matches && hasVersionData(session.matches, s.ethnicityVersion)) {
        try { await restoreFetchUI(guid) } catch (e) { console.log('[MatchFetch] restore error:', e) }
      }
      await Promise.all([
        fetchMatchCount(guid),
        checkCanEdit(guid),
        fetchPaternalClusters(guid)
      ])
      s.profileLoading = false
      m.redraw()
    }
  }

  var Pagination = {
    view: function (vnode) {
      var cp = vnode.attrs.currentPage
      var tp = vnode.attrs.totalPages
      var range = []
      var startPage = Math.max(1, cp - 2)
      var endPage = Math.min(tp, cp + 2)
      if (startPage > 1) { range.push(1); if (startPage > 2) range.push('...') }
      for (var pi = startPage; pi <= endPage; pi++) range.push(pi)
      if (endPage < tp) { if (endPage < tp - 1) range.push('...'); range.push(tp) }
      return m('.pagination', [
        m('button.page-btn', { disabled: cp <= 1, onclick: function () { s.currentPage = cp - 1; m.redraw() } }, '\u25C0'),
        range.map(function (p) {
          if (p === '...') return m('span.page-dots', '...')
          return m('button.page-btn' + (p === cp ? '.page-active' : ''), { onclick: function () { s.currentPage = p; m.redraw() } }, String(p))
        }),
        m('button.page-btn', { disabled: cp >= tp, onclick: function () { s.currentPage = cp + 1; m.redraw() } }, '\u25B6')
      ])
    }
  }

  m.mount(document.getElementById('results'), App)
})()