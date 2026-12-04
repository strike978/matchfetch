;(function () {
  'use strict'

  // Ethnic Groups view: shows the matches that satisfy the user's ancestry
  // rules. Groups can be added, edited, and removed on the page itself; custom
  // groups are saved per version in localStorage. The packaged JSON files are
  // the defaults used until the user makes an edit.

  var PAGE_SIZE = 20
  var STORAGE_PREFIX = 'mf_ethnic_groups_'

  var configPromises = {}
  var regionLists = {}
  var regionPromises = {}
  var indexCache = null
  var resultCache = null

  // ---------------------------------------------------------------- config

  function configFile(version) {
    return 'data/ancestry/ethnic_groups_' + String(version) + '.json'
  }

  function loadDefaultConfig(version) {
    version = String(version)
    if (configPromises[version]) return configPromises[version]
    configPromises[version] = fetch(chrome.runtime.getURL(configFile(version))).then(function (r) {
      if (!r.ok) throw new Error('No rules for ' + version)
      return r.json()
    })
    return configPromises[version]
  }

  // ------------------------------------------------------- storage / groups

  function storageKey(version) {
    return STORAGE_PREFIX + String(version)
  }

  function normalizeGroup(g) {
    if (!g || typeof g !== 'object') return null

    var conditions = []
    var seen = {}

    function addCondition(kind, key, min, max) {
      key = String(key || '')
      if (!key) return
      var id = kind + ':' + key
      if (seen[id]) return
      seen[id] = true
      conditions.push({ kind: kind, key: key, min: clampPct(min), max: parseMax(max) })
    }

    if (Array.isArray(g.conditions)) {
      for (var i = 0; i < g.conditions.length; i++) {
        var c = g.conditions[i]
        if (!c || typeof c !== 'object') continue
        if (c.kind === 'macro') {
          addCondition('macro', c.key, c.min, c.max)
        } else if (c.kind === 'region') {
          addCondition('region', c.key, c.min, c.max)
        } else if (Array.isArray(c.keys)) {
          // Intermediate region-set shape. Split into per-region conditions.
          var keys = c.keys.map(String).filter(Boolean)
          for (var j = 0; j < keys.length; j++) {
            addCondition('region', keys[j], keys.length === 1 ? c.min : 0, keys.length === 1 ? c.max : null)
          }
        }
      }
    } else if (Array.isArray(g.regionKeys) || Array.isArray(g.macroKeys)) {
      var rKeys = Array.isArray(g.regionKeys) ? g.regionKeys.map(String).filter(Boolean) : []
      var mKeys = Array.isArray(g.macroKeys) ? g.macroKeys.map(String).filter(Boolean) : []
      for (var r = 0; r < rKeys.length; r++) {
        addCondition('region', rKeys[r], rKeys.length === 1 ? g.regionMin : 0, rKeys.length === 1 ? g.regionMax : null)
      }
      for (var m = 0; m < mKeys.length; m++) {
        addCondition('macro', mKeys[m], mKeys.length === 1 ? g.macroMin : 0, mKeys.length === 1 ? g.macroMax : null)
      }
    } else if (Array.isArray(g.regions)) {
      var oldKeys = g.regions.map(String).filter(Boolean)
      for (var k = 0; k < oldKeys.length; k++) {
        addCondition('region', oldKeys[k], oldKeys.length === 1 ? g.min : 0, null)
      }
    }

    if (!conditions.length) return null
    return {
      id: String(g.id || ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7))),
      label: String(g.label || '').trim() || 'Group',
      conditions: conditions,
      onlySelected: g.onlySelected != null ? !!g.onlySelected : !!g.onlyGroup
    }
  }

  function readStoredGroups(version) {
    try {
      var raw = window.localStorage.getItem(storageKey(version))
      if (raw == null) return null
      var groups = JSON.parse(raw)
      if (!Array.isArray(groups)) return null
      var out = []
      for (var i = 0; i < groups.length; i++) {
        var g = normalizeGroup(groups[i])
        if (g) out.push(g)
      }
      return out
    } catch (e) {
      return null
    }
  }

  function writeStoredGroups(version, groups) {
    try {
      window.localStorage.setItem(storageKey(version), JSON.stringify(groups))
      return true
    } catch (e) {
      return false
    }
  }

  // Convert a packaged rule config into editable per-region / per-macro
  // conditions. A category with more than one region is split into individual
  // region conditions; when "only selected" is on those still require the
  // match to be made up entirely of the category's regions.
  function configToGroups(config) {
    var groups = []
    var rules = config.rules || []
    var categories = config.categories || {}
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i]
      if (!rule) continue

      var conditions = []
      var seen = {}
      function addCondition(kind, key, min, max) {
        key = String(key || '')
        if (!key) return
        var id = kind + ':' + key
        if (seen[id]) return
        seen[id] = true
        conditions.push({ kind: kind, key: key, min: clampPct(min), max: parseMax(max) })
      }

      var must = rule.must || []
      for (var j = 0; j < must.length; j++) {
        var cond = must[j]
        if (!cond) continue
        var min = cond.min != null ? clampPct(cond.min) : 0
        var max = cond.max != null ? parseMax(cond.max) : null
        if (cond.region) {
          addCondition('region', cond.region, min, max)
        } else if (cond.macro) {
          addCondition('macro', cond.macro, min, max)
        } else if (cond.macros && cond.macros.length) {
          var macroKeys = cond.macros.map(String).filter(Boolean)
          for (var m = 0; m < macroKeys.length; m++) {
            addCondition('macro', macroKeys[m], macroKeys.length === 1 ? min : 0, macroKeys.length === 1 ? max : null)
          }
        } else if (cond.category && categories[cond.category]) {
          var keys = (categories[cond.category].keys || []).map(String).filter(Boolean)
          for (var k = 0; k < keys.length; k++) {
            addCondition('region', keys[k], keys.length === 1 ? min : 0, keys.length === 1 ? max : null)
          }
        }
      }

      if (!conditions.length) continue
      var onlySelected = !!(
        (rule.only && rule.only.length) ||
        (rule.onlyRegions && rule.onlyRegions.length) ||
        (rule.onlyMacros && rule.onlyMacros.length)
      )
      groups.push({
        id: String(rule.id || ('g_' + i)),
        label: String(rule.label || rule.id || ('Group ' + (i + 1))),
        conditions: conditions,
        onlySelected: onlySelected
      })
    }
    return groups
  }

  function groupsToConfig(version, groups) {
    var config = {
      version: String(version),
      minTotalPercent: 100,
      categories: {},
      rules: []
    }
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i]
      if (!g || !g.label || !Array.isArray(g.conditions) || !g.conditions.length) continue
      var gid = g.id || i
      var must = []
      var onlyRegions = []
      var onlyMacros = []

      for (var j = 0; j < g.conditions.length; j++) {
        var cond = g.conditions[j]
        if (!cond) continue
        var min = clampPct(cond.min)
        var max = parseMax(cond.max)
        if (cond.kind === 'macro') {
          if (!cond.key) continue
          var macroCond = { macro: String(cond.key), min: min }
          if (max != null) macroCond.max = max
          must.push(macroCond)
          onlyMacros.push(String(cond.key))
        } else {
          if (!cond.key) continue
          var regionCond = { region: String(cond.key), min: min }
          if (max != null) regionCond.max = max
          must.push(regionCond)
          onlyRegions.push(String(cond.key))
        }
      }

      if (!must.length) continue
      var rule = {
        id: 'rule_' + gid,
        label: g.label,
        description: g.label,
        must: must
      }
      if (g.onlySelected) {
        rule.onlyRegions = uniqueStrings(onlyRegions)
        rule.onlyMacros = uniqueStrings(onlyMacros)
      }
      config.rules.push(rule)
    }
    return config
  }

  function loadVersionGroups(version) {
    version = String(version)
    var stored = readStoredGroups(version)
    if (stored !== null) return Promise.resolve({ groups: stored, custom: true })
    return loadDefaultConfig(version).then(function (config) {
      return { groups: configToGroups(config), custom: false }
    })
  }

  // ------------------------------------------------------------ rule engine

  function buildIndex(config) {
    if (indexCache && indexCache.config === config) return indexCache
    var byKey = {}
    var categories = config.categories || {}
    for (var id in categories) {
      if (!Object.prototype.hasOwnProperty.call(categories, id)) continue
      var keys = categories[id].keys || []
      for (var i = 0; i < keys.length; i++) {
        var key = String(keys[i])
        if (!byKey[key]) byKey[key] = []
        byKey[key].push(id)
      }
    }
    indexCache = { config: config, byKey: byKey }
    return indexCache
  }

  function regionsFor(sm, version) {
    if (!sm || !sm.regions) return null
    var v = String(version || '2026')
    if (Array.isArray(sm.regions)) {
      return String(sm.version || '2025') === v ? sm.regions : null
    }
    return sm.regions[v] || null
  }

  function cleanName(name) {
    return String(name == null ? '' : name).replace(/\s+/g, ' ').trim()
  }

  function titleize(str) {
    if (!str) return ''
    return String(str).replace(/_/g, ' ').replace(/\w\S*/g, function (txt) {
      return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase()
    })
  }

  function clampPct(value) {
    var n = Number(value)
    if (isNaN(n)) return 0
    return Math.max(0, Math.min(100, n))
  }

  function parseMax(value) {
    if (value == null || value === '') return null
    var n = Number(value)
    if (isNaN(n)) return null
    return Math.max(0, Math.min(100, n))
  }

  function uniqueStrings(list) {
    var seen = {}
    var out = []
    for (var i = 0; i < list.length; i++) {
      var value = String(list[i])
      if (!seen[value]) { seen[value] = true; out.push(value) }
    }
    return out
  }

  function byCmDesc(a, b) {
    var ca = a && a.relationship && a.relationship.sharedCentimorgans || 0
    var cb = b && b.relationship && b.relationship.sharedCentimorgans || 0
    return cb - ca
  }

  function matchesRule(rule, byKey, categoryTotals, macroTotals, macroByKey, total, config, index) {
    var minTotal = rule.minTotalPercent != null
      ? rule.minTotalPercent
      : (config.minTotalPercent != null ? config.minTotalPercent : 100)
    if (total < minTotal) return false

    var must = rule.must || []
    for (var i = 0; i < must.length; i++) {
      var cond = must[i]
      var pct = 0
      if (cond.region) pct = byKey[String(cond.region)] || 0
      else if (cond.category) pct = categoryTotals[cond.category] || 0
      else if (cond.macro) pct = macroTotals[cond.macro] || 0
      else if (cond.macros && cond.macros.length) {
        for (var mi = 0; mi < cond.macros.length; mi++) pct += macroTotals[String(cond.macros[mi])] || 0
      }
      if (cond.min != null && pct < cond.min) return false
      if (cond.max != null && pct > cond.max) return false
    }

    var only = rule.only || []
    var onlyRegions = rule.onlyRegions || []
    var onlyMacros = rule.onlyMacros || []
    if (only.length || onlyRegions.length || onlyMacros.length) {
      var outsideMax = rule.outsideMax != null ? rule.outsideMax : 0
      var allowedCats = {}
      for (var a = 0; a < only.length; a++) allowedCats[only[a]] = true
      var allowedRegions = {}
      for (var r = 0; r < onlyRegions.length; r++) allowedRegions[String(onlyRegions[r])] = true
      var allowedMacros = {}
      for (var m = 0; m < onlyMacros.length; m++) allowedMacros[String(onlyMacros[m])] = true

      for (var key in byKey) {
        if (!Object.prototype.hasOwnProperty.call(byKey, key)) continue
        if (byKey[key] <= outsideMax) continue
        var ok = !!allowedRegions[key] || !!allowedMacros[macroByKey[key]]
        if (!ok) {
          var cats = index.byKey[key] || []
          for (var c = 0; c < cats.length; c++) {
            if (allowedCats[cats[c]]) { ok = true; break }
          }
        }
        if (!ok) return false
      }
    }
    return true
  }

  function classify(matches, sessionMatches, config, version) {
    var index = buildIndex(config)
    var minTotal = config.minTotalPercent != null ? config.minTotalPercent : 100
    var v = String(version || config.version || '2026')
    var rules = config.rules || []
    var groups = []

    for (var gi = 0; gi < rules.length; gi++) {
      var rule = rules[gi]
      groups.push({
        rule: rule,
        label: rule.label || rule.id || ('Rule ' + (gi + 1)),
        matches: []
      })
    }

    var checked = 0
    var matched = 0

    for (var mi = 0; mi < matches.length; mi++) {
      var match = matches[mi]
      if (!match) continue
      var sm = sessionMatches && sessionMatches[String(match.sampleId)]
      var regs = regionsFor(sm, v)
      if (!regs || !regs.length) continue

      var total = 0
      var byKey = {}
      var categoryTotals = {}
      var macroTotals = {}
      var macroByKey = {}

      for (var ri = 0; ri < regs.length; ri++) {
        var reg = regs[ri]
        if (!reg) continue
        var pct = Number(reg.percentage)
        if (!(pct > 0)) continue
        total += pct

        var key = String(reg.key || '')
        if (!key) continue
        byKey[key] = (byKey[key] || 0) + pct

        var cats = index.byKey[key]
        if (cats) {
          for (var ci = 0; ci < cats.length; ci++) {
            categoryTotals[cats[ci]] = (categoryTotals[cats[ci]] || 0) + pct
          }
        }

        var macro = reg.macroRegionKey || 'other'
        macroTotals[macro] = (macroTotals[macro] || 0) + pct
        macroByKey[key] = macro
      }

      if (!(total > 0) || total < minTotal) continue
      checked++

      for (var r = 0; r < rules.length; r++) {
        if (matchesRule(rules[r], byKey, categoryTotals, macroTotals, macroByKey, total, config, index)) {
          groups[r].matches.push(match)
          matched++
          break
        }
      }
    }

    var active = []
    for (var g = 0; g < groups.length; g++) {
      if (!groups[g].matches.length) continue
      groups[g].matches.sort(byCmDesc)
      active.push(groups[g])
    }

    return {
      total: matches.length,
      checked: checked,
      matched: matched,
      groups: active
    }
  }

  function classifyCached(matches, sessionMatches, config, dataVersion, version) {
    if (resultCache &&
        resultCache.matches === matches &&
        resultCache.sessionMatches === sessionMatches &&
        resultCache.config === config &&
        resultCache.length === matches.length &&
        resultCache.dataVersion === dataVersion &&
        resultCache.version === version) {
      return resultCache.result
    }
    var result = classify(matches, sessionMatches, config, version)
    resultCache = {
      matches: matches,
      sessionMatches: sessionMatches,
      config: config,
      length: matches.length,
      dataVersion: dataVersion,
      version: version,
      result: result
    }
    return result
  }

  // ------------------------------------------------------- available regions

  function regionListFromMap(map) {
    var list = []
    for (var id in map) {
      if (!Object.prototype.hasOwnProperty.call(map, id)) continue
      list.push({ key: String(id), name: cleanName(map[id] || id) })
    }
    list.sort(function (a, b) { return a.name.localeCompare(b.name) })
    return list
  }

  function loadRegionList(version, attrs) {
    version = String(version)
    if (regionLists[version]) return Promise.resolve(regionLists[version])
    if (regionPromises[version]) return regionPromises[version]

    // The app already has the active version's region map in memory.
    if (attrs && attrs.regionMap && String(attrs.regionMapVersion || '') === version) {
      regionLists[version] = regionListFromMap(attrs.regionMap)
      return Promise.resolve(regionLists[version])
    }

    regionPromises[version] = fetch(chrome.runtime.getURL('data/ancestry/regions_' + version + '.json')).then(function (r) {
      if (!r.ok) throw new Error('No regions for ' + version)
      return r.json()
    }).then(function (data) {
      var list = []
      for (var id in data) {
        if (!Object.prototype.hasOwnProperty.call(data, id)) continue
        list.push({ key: String(id), name: cleanName(data[id].displayName || id) })
      }
      list.sort(function (a, b) { return a.name.localeCompare(b.name) })
      regionLists[version] = list
      return list
    })
    return regionPromises[version]
  }

  function collectAvailableRegions(sessionMatches, version) {
    var byKey = {}
    var sids = Object.keys(sessionMatches || {})
    for (var i = 0; i < sids.length; i++) {
      var regs = regionsFor(sessionMatches[sids[i]], version)
      if (!regs) continue
      for (var j = 0; j < regs.length; j++) {
        var reg = regs[j]
        if (!reg || !(Number(reg.percentage) > 0)) continue
        var key = String(reg.key || '')
        if (!key || byKey[key]) continue
        byKey[key] = cleanName(reg.displayName || key)
      }
    }
    return Object.keys(byKey).sort(function (a, b) {
      return byKey[a].localeCompare(byKey[b])
    }).map(function (key) {
      return { key: key, name: byKey[key] }
    })
  }

  function collectAvailableMacros(sessionMatches, version) {
    var byKey = {}
    var sids = Object.keys(sessionMatches || {})
    for (var i = 0; i < sids.length; i++) {
      var regs = regionsFor(sessionMatches[sids[i]], version)
      if (!regs) continue
      for (var j = 0; j < regs.length; j++) {
        var reg = regs[j]
        if (!reg || !(Number(reg.percentage) > 0)) continue
        var macro = reg.macroRegionKey
        if (macro && !byKey[macro]) byKey[macro] = titleize(macro)
      }
    }
    return Object.keys(byKey).sort(function (a, b) {
      return byKey[a].localeCompare(byKey[b])
    }).map(function (key) {
      return { key: key, name: byKey[key] }
    })
  }

  function collectRegionMacros(sessionMatches, version) {
    var map = {}
    var sids = Object.keys(sessionMatches || {})
    for (var i = 0; i < sids.length; i++) {
      var regs = regionsFor(sessionMatches[sids[i]], version)
      if (!regs) continue
      for (var j = 0; j < regs.length; j++) {
        var reg = regs[j]
        if (!reg || !(Number(reg.percentage) > 0)) continue
        var key = String(reg.key || '')
        if (!key || !reg.macroRegionKey) continue
        map[key] = String(reg.macroRegionKey)
      }
    }
    return map
  }

  // ------------------------------------------------------------------- UI

  function relText(r) {
    r = r || {}
    var parts = []
    if (r.sharedCentimorgans) parts.push(m('span', [m('span.num', r.sharedCentimorgans), ' cM']))
    if (r.sharedCentimorgans && r.numSharedSegments) parts.push(' across ')
    if (r.numSharedSegments) parts.push(m('span', [m('span.num', r.numSharedSegments), ' segments']))
    return parts.length ? m('.rel-text', parts) : null
  }

  function genderClass(p) {
    if (p && p.displayGender === 'M') return 'gender-m'
    if (p && p.displayGender === 'F') return 'gender-f'
    return 'gender-n'
  }

  function renderMatch(item, ruleLabel, attrs) {
    var match = item
    var sid = String(match.sampleId)
    var p = attrs.profileData && attrs.profileData[sid] || {}
    var sm = attrs.sessionMatches && attrs.sessionMatches[sid]
    var initials = p.matchNameInitials || sm && sm.matchNameInitials || '?'
    var displayName = p.matchName || sm && sm.matchName || 'Unknown'
    var photoUrl = p.photoUrl || sm && sm.photoUrl
    var gc = genderClass(p.displayGender ? p : sm)

    return m('.card.match-card.ethnic-groups-match', {
      key: sid,
      onclick: function () { if (attrs.onOpen) attrs.onOpen(match) }
    }, [
      m('.card-top', [
        photoUrl
          ? m('img.avatar', { src: photoUrl })
          : m('.avatar.avatar-initials.' + gc, initials),
        m('.card-name-wrap', [
          m('span.card-name', attrs.hideNames ? initials : displayName)
        ])
      ]),
      m('.card-details', [
        relText(match.relationship),
        m('span.ethnic-groups-badge', ruleLabel)
      ])
    ])
  }

  function pagination(currentPage, totalPages, onGo) {
    var range = []
    var startPage = Math.max(1, currentPage - 2)
    var endPage = Math.min(totalPages, currentPage + 2)
    if (startPage > 1) { range.push(1); if (startPage > 2) range.push('...') }
    for (var pi = startPage; pi <= endPage; pi++) range.push(pi)
    if (endPage < totalPages) { if (endPage < totalPages - 1) range.push('...'); range.push(totalPages) }
    return m('.pagination', [
      m('button.page-btn', {
        disabled: currentPage <= 1,
        onclick: function () { if (currentPage > 1) onGo(currentPage - 1) }
      }, '\u25C0'),
      range.map(function (p) {
        if (p === '...') return m('span.page-dots', '...')
        return m('button.page-btn' + (p === currentPage ? '.page-active' : ''), {
          onclick: function () { onGo(p) }
        }, String(p))
      }),
      m('button.page-btn', {
        disabled: currentPage >= totalPages,
        onclick: function () { if (currentPage < totalPages) onGo(currentPage + 1) }
      }, '\u25B6')
    ])
  }

  // --------------------------------------------------------- group manager

  function ensureAvailableRegions(vnode) {
    var state = vnode.state
    var version = String(vnode.attrs.version || '2026')
    if (state.availableRegionsVersion === version) return
    state.availableRegionsVersion = version

    // The app already has the active version's region map, so use it without
    // an async round-trip.
    if (vnode.attrs.regionMap && String(vnode.attrs.regionMapVersion || '') === version) {
      state.availableRegions = regionListFromMap(vnode.attrs.regionMap)
      state.availableMacros = collectAvailableMacros(vnode.attrs.sessionMatches, version)
      state.regionMacros = collectRegionMacros(vnode.attrs.sessionMatches, version)
      state.availableRegionsLoading = false
      return
    }

    state.availableRegions = null
    state.availableMacros = null
    state.regionMacros = null
    state.availableRegionsLoading = true
    loadRegionList(version, vnode.attrs).then(function (list) {
      if (state.availableRegionsVersion !== version) return
      state.availableRegions = list.length ? list : collectAvailableRegions(vnode.attrs.sessionMatches, version)
      state.availableMacros = collectAvailableMacros(vnode.attrs.sessionMatches, version)
      state.regionMacros = collectRegionMacros(vnode.attrs.sessionMatches, version)
      state.availableRegionsLoading = false
      if (typeof m !== 'undefined') m.redraw()
    }).catch(function () {
      if (state.availableRegionsVersion !== version) return
      state.availableRegions = collectAvailableRegions(vnode.attrs.sessionMatches, version)
      state.availableMacros = collectAvailableMacros(vnode.attrs.sessionMatches, version)
      state.regionMacros = collectRegionMacros(vnode.attrs.sessionMatches, version)
      state.availableRegionsLoading = false
      if (typeof m !== 'undefined') m.redraw()
    })
  }

  function toggleManager(vnode) {
    var state = vnode.state
    state.showManager = !state.showManager
    if (!state.showManager) {
      state.editing = null
      state.formError = ''
    }
    m.redraw()
  }

  function openAddForm(vnode) {
    var state = vnode.state
    state.editing = {
      index: -1,
      label: '',
      conditions: {},
      search: '',
      showAllAdd: false,
      onlySelected: true
    }
    state.formError = ''
    ensureAvailableRegions(vnode)
    m.redraw()
  }

  function openEditForm(vnode, index) {
    var state = vnode.state
    var group = state.groups && state.groups[index]
    if (!group) return

    var conditions = {}
    for (var i = 0; i < group.conditions.length; i++) {
      var cond = group.conditions[i]
      conditions[cond.kind + ':' + cond.key] = {
        kind: cond.kind,
        key: cond.key,
        min: cond.min,
        max: cond.max != null ? cond.max : ''
      }
    }

    state.editing = {
      index: index,
      label: group.label,
      conditions: conditions,
      search: '',
      showAllAdd: false,
      onlySelected: group.onlySelected
    }
    state.formError = ''
    ensureAvailableRegions(vnode)
    m.redraw()
  }

  function persistGroups(vnode, groups) {
    var state = vnode.state
    var version = String(vnode.attrs.version || '2026')
    if (!writeStoredGroups(version, groups)) {
      state.formError = 'Could not save your groups.'
      m.redraw()
      return false
    }
    return true
  }

  function saveForm(vnode) {
    var state = vnode.state
    var form = state.editing
    if (!form) return

    var label = String(form.label || '').trim()
    if (!label) { state.formError = 'Enter a group name.'; m.redraw(); return }

    var conditions = []
    for (var id in form.conditions) {
      var cond = form.conditions[id]
      if (!cond || !cond.key) continue
      var min = cond.min != null && cond.min !== '' ? Number(cond.min) : 0
      if (isNaN(min) || min < 0 || min > 100) {
        state.formError = 'Minimum % must be between 0 and 100.'
        m.redraw()
        return
      }
      var max = null
      if (cond.max != null && cond.max !== '') {
        max = Number(cond.max)
        if (isNaN(max) || max < 0 || max > 100) {
          state.formError = 'Maximum % must be between 0 and 100.'
          m.redraw()
          return
        }
        if (max < min) {
          state.formError = 'Maximum % must be at least the minimum %.'
          m.redraw()
          return
        }
      }
      conditions.push({
        kind: cond.kind === 'macro' ? 'macro' : 'region',
        key: String(cond.key),
        min: min,
        max: max
      })
    }
    if (!conditions.length) {
      state.formError = 'Select at least one region or macro region.'
      m.redraw()
      return
    }

    var group = {
      id: form.index >= 0 && state.groups[form.index]
        ? state.groups[form.index].id
        : ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
      label: label,
      conditions: conditions,
      onlySelected: !!form.onlySelected
    }

    var groups = state.groups ? state.groups.slice() : []
    if (form.index >= 0) groups[form.index] = group
    else groups.push(group)

    if (!persistGroups(vnode, groups)) return

    state.groups = groups
    state.config = groupsToConfig(String(vnode.attrs.version || '2026'), groups)
    state.custom = true
    state.editing = null
    state.formError = ''
    state.page = 1
    state.ruleIndex = 0
    m.redraw()
  }

  function deleteGroup(vnode, index) {
    var state = vnode.state
    var group = state.groups && state.groups[index]
    if (!group) return
    if (!window.confirm('Remove group "' + group.label + '"?')) return

    var groups = state.groups.slice()
    groups.splice(index, 1)
    if (!persistGroups(vnode, groups)) return

    state.groups = groups
    state.config = groupsToConfig(String(vnode.attrs.version || '2026'), groups)
    state.custom = true
    state.page = 1
    state.ruleIndex = 0
    m.redraw()
  }

  function dateStamp() {
    var d = new Date()
    function p(n) { return (n < 10 ? '0' : '') + n }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }

  function exportEthnicGroups(vnode) {
    var state = vnode.state
    var version = String(vnode.attrs.version || '2026')
    var payload = {
      type: 'matchfetch-ethnic-groups',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      groups: {}
    }

    try {
      for (var i = 0; i < window.localStorage.length; i++) {
        var key = window.localStorage.key(i)
        if (!key || key.indexOf(STORAGE_PREFIX) !== 0) continue
        var storedVersion = key.slice(STORAGE_PREFIX.length)
        var stored = readStoredGroups(storedVersion)
        if (stored !== null) payload.groups[storedVersion] = stored
      }
    } catch (e) { }

    if (state.groups) payload.groups[version] = state.groups

    var versions = Object.keys(payload.groups).sort()
    if (!versions.length) {
      state.managerMessage = 'No groups to export.'
      state.managerError = true
      m.redraw()
      return
    }

    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = 'matchfetch-ethnic-groups-' + dateStamp() + '.json'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)

    state.managerMessage = 'Exported groups for ' + versions.join(', ') + '.'
    state.managerError = false
    m.redraw()
  }

  function importEthnicGroups(vnode) {
    var state = vnode.state
    var version = String(vnode.attrs.version || '2026')

    var input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.style.display = 'none'
    document.body.appendChild(input)

    input.onchange = function () {
      var file = input.files && input.files[0]
      if (input.parentNode) input.parentNode.removeChild(input)
      if (!file) return

      var reader = new FileReader()
      reader.onload = function () {
        try {
          var data = JSON.parse(reader.result)
          var byVersion = {}
          if (Array.isArray(data)) {
            byVersion[version] = data
          } else if (data && data.groups && typeof data.groups === 'object' && !Array.isArray(data.groups)) {
            for (var v in data.groups) {
              if (Array.isArray(data.groups[v])) byVersion[String(v)] = data.groups[v]
            }
          } else {
            throw new Error('Unrecognized file format.')
          }

          var versions = Object.keys(byVersion)
          if (!versions.length) throw new Error('No groups found in the file.')

          var normalized = {}
          for (var i = 0; i < versions.length; i++) {
            var ver = versions[i]
            var list = byVersion[ver]
            var out = []
            for (var j = 0; j < list.length; j++) {
              var group = normalizeGroup(list[j])
              if (group) out.push(group)
            }
            if (list.length && !out.length) throw new Error('No valid groups found for ' + ver + '.')
            normalized[ver] = out
          }

          versions.sort()
          if (!window.confirm('Import groups for ' + versions.join(', ') + '? This will replace custom groups for those versions.')) return

          for (var k = 0; k < versions.length; k++) {
            var v2 = versions[k]
            if (!writeStoredGroups(v2, normalized[v2])) throw new Error('Could not save groups for ' + v2 + '.')
          }

          if (normalized[version]) {
            state.groups = normalized[version]
            state.custom = true
            state.config = groupsToConfig(version, state.groups)
            state.editing = null
            state.page = 1
            state.ruleIndex = 0
          }

          state.managerMessage = 'Imported groups for ' + versions.join(', ') + '.'
          state.managerError = false
          m.redraw()
        } catch (err) {
          state.managerMessage = 'Could not import: ' + (err && err.message || String(err))
          state.managerError = true
          m.redraw()
        }
      }
      reader.onerror = function () {
        state.managerMessage = 'Could not read the selected file.'
        state.managerError = true
        m.redraw()
      }
      reader.readAsText(file)
    }

    input.click()
    setTimeout(function () {
      if (input.parentNode) input.parentNode.removeChild(input)
    }, 60000)
  }

  function renderForm(vnode) {
    var state = vnode.state
    var form = state.editing

    var items = []
    var macros = state.availableMacros || []
    for (var i = 0; i < macros.length; i++) {
      items.push({ kind: 'macro', key: macros[i].key, name: macros[i].name })
    }
    var regions = state.availableRegions || []
    for (var j = 0; j < regions.length; j++) {
      var regionKey = regions[j].key
      var regionMacro = state.regionMacros && state.regionMacros[regionKey]
      if (!regionMacro) continue
      items.push({ kind: 'region', key: regionKey, name: regions[j].name, macro: regionMacro })
    }

    var byId = {}
    for (var n = 0; n < items.length; n++) byId[items[n].kind + ':' + items[n].key] = items[n]
    for (var selectedId in form.conditions) {
      if (byId[selectedId]) continue
      var selected = form.conditions[selectedId]
      var fallback = {
        kind: selected.kind,
        key: selected.key,
        name: selected.kind === 'macro' ? titleize(selected.key) : selected.key,
        macro: selected.kind === 'region' && state.regionMacros ? state.regionMacros[selected.key] || null : null
      }
      items.push(fallback)
      byId[selectedId] = fallback
    }

    function rangeFields(cond) {
      return m('.ethnic-groups-item-range', [
        m('label.ethnic-groups-inline-field', [
          m('span', 'Min'),
          m('input.ethnic-groups-range-input', {
            type: 'number', min: 0, max: 100, value: cond.min,
            oninput: function (e) { cond.min = e.target.value }
          })
        ]),
        m('label.ethnic-groups-inline-field', [
          m('span', 'Max'),
          m('input.ethnic-groups-range-input', {
            type: 'number', min: 0, max: 100, value: cond.max, placeholder: 'None',
            oninput: function (e) { cond.max = e.target.value }
          })
        ])
      ])
    }

    var selectedIds = Object.keys(form.conditions)
    var selectedRows = selectedIds.map(function (id) {
      var cond = form.conditions[id]
      var item = byId[id] || { kind: cond.kind, key: cond.key, name: cond.kind === 'macro' ? titleize(cond.key) : cond.key }
      return m('.ethnic-groups-region-row', { key: 'sel:' + id }, [
        m('.ethnic-groups-selected-name', [
          m('span', item.name),
          item.kind === 'macro' ? m('span.ethnic-groups-macro-tag', 'Macro-region') : null
        ]),
        rangeFields(cond),
        m('button.ethnic-groups-remove-btn', {
          title: 'Remove',
          onclick: function () { delete form.conditions[id]; m.redraw() }
        }, '\u00D7')
      ])
    })

    // Group unselected regions under their macro regions for the add list.
    var groupsByKey = {}
    var groups = []
    for (var mi = 0; mi < items.length; mi++) {
      var item = items[mi]
      if (item.kind !== 'macro') continue
      var group = groupsByKey[item.key]
      if (!group) {
        group = groupsByKey[item.key] = { key: item.key, name: item.name, macroItem: item, regions: [] }
        groups.push(group)
      }
    }
    var otherGroup = null
    for (var ri = 0; ri < items.length; ri++) {
      var region = items[ri]
      if (region.kind !== 'region') continue
      var group = region.macro ? groupsByKey[region.macro] : null
      if (!group) {
        if (!otherGroup) {
          otherGroup = { key: null, name: 'Other regions', macroItem: null, regions: [] }
          groups.push(otherGroup)
        }
        group = otherGroup
      }
      group.regions.push(region)
    }
    for (var gi = 0; gi < groups.length; gi++) {
      groups[gi].regions.sort(function (a, b) { return a.name.localeCompare(b.name) })
    }
    groups.sort(function (a, b) { return a.name.localeCompare(b.name) })

    var query = String(form.search || '').toLowerCase()
    var showFullList = !selectedIds.length || !!query || !!form.showAllAdd
    var addBody

    if (!showFullList) {
      addBody = m('.ethnic-groups-add-hint', [
        m('span', 'Search above to add more regions or macro regions.'),
        m('button.ethnic-groups-mini-btn', {
          onclick: function () { form.showAllAdd = true; m.redraw() }
        }, 'Browse all')
      ])
    } else if (state.availableRegionsLoading && !items.length) {
      addBody = m('.ethnic-groups-manager-empty', 'Loading regions\u2026')
    } else {
      var visibleGroups = []
      for (var vi = 0; vi < groups.length; vi++) {
        var g = groups[vi]
        var macroSelected = !!(g.macroItem && form.conditions['macro:' + g.key])
        var macroMatches = !!g.macroItem && (!query || g.macroItem.name.toLowerCase().indexOf(query) !== -1)
        var unselectedRegions = g.regions.filter(function (region) {
          var id = 'region:' + region.key
          if (form.conditions[id]) return false
          return macroMatches || !query || region.name.toLowerCase().indexOf(query) !== -1
        })
        if (query) {
          if (!macroMatches && !unselectedRegions.length) continue
        } else {
          if (g.macroItem) {
            if (macroSelected && !unselectedRegions.length) continue
          } else if (!unselectedRegions.length) {
            continue
          }
        }
        visibleGroups.push({ group: g, macroSelected: macroSelected, regions: unselectedRegions })
      }

      if (!visibleGroups.length) {
        addBody = m('.ethnic-groups-manager-empty', items.length
          ? (query ? 'No regions match your search.' : 'All regions are selected.')
          : 'No regions available for this version.')
      } else {
        addBody = visibleGroups.map(function (entry) {
          var g = entry.group
          var rows = []
          if (g.macroItem) {
            if (entry.macroSelected) {
              rows.push(m('.ethnic-groups-macro-group-title', { key: 'group:' + g.key }, [
                m('span', g.name),
                m('span.ethnic-groups-macro-tag', 'Macro-region')
              ]))
            } else {
              var macroId = 'macro:' + g.key
              rows.push(m('label.ethnic-groups-region-check.ethnic-groups-macro-group-title', { key: 'group:' + g.key }, [
                m('input', {
                  type: 'checkbox',
                  checked: false,
                  onchange: function (e) {
                    if (!e.target.checked) return
                    form.conditions[macroId] = { kind: 'macro', key: g.key, min: 0, max: '' }
                    m.redraw()
                  }
                }),
                m('span', g.name),
                m('span.ethnic-groups-macro-tag', 'Macro-region')
              ]))
            }
          } else {
            rows.push(m('.ethnic-groups-macro-group-title', { key: 'group:other' }, g.name))
          }

          var regionRows = entry.regions.map(function (region) {
            var id = 'region:' + region.key
            return m('label.ethnic-groups-region-check.ethnic-groups-macro-child', { key: id }, [
              m('input', {
                type: 'checkbox',
                checked: false,
                onchange: function (e) {
                  if (!e.target.checked) return
                  form.conditions[id] = { kind: 'region', key: region.key, min: 0, max: '' }
                  m.redraw()
                }
              }),
              m('span', region.name)
            ])
          })

          return m('.ethnic-groups-macro-group', { key: g.key || 'other' }, rows.concat(regionRows))
        })
      }
    }

    return m('.ethnic-groups-form', [
      m('label.ethnic-groups-field', [
        m('span.ethnic-groups-field-label', 'Group name'),
        m('input.ethnic-groups-input', {
          value: form.label,
          placeholder: 'e.g. Sephardic Jewish',
          oninput: function (e) { form.label = e.target.value }
        })
      ]),
      m('.ethnic-groups-condition', [
        m('.ethnic-groups-condition-head', [
          m('.ethnic-groups-condition-title', 'Selected (' + selectedIds.length + ')')
        ]),
        selectedRows.length
          ? m('.ethnic-groups-region-list.ethnic-groups-selected-list', selectedRows)
          : m('.ethnic-groups-manager-empty', 'Nothing selected yet.'),
        m('.ethnic-groups-add-divider', 'Add'),
        m('input.ethnic-groups-input', {
          placeholder: 'Search regions and macro regions\u2026',
          value: form.search || '',
          oninput: function (e) { form.search = e.target.value; m.redraw() }
        }),
        m('.ethnic-groups-region-list', addBody)
      ]),
      m('label.ethnic-groups-check', [
        m('input', {
          type: 'checkbox',
          checked: form.onlySelected,
          onchange: function (e) { form.onlySelected = e.target.checked; m.redraw() }
        }),
        'Only count matches with no other ancestry'
      ]),
      state.formError ? m('.ethnic-groups-form-error', state.formError) : null,
      m('.ethnic-groups-form-actions', [
        m('button.ethnic-groups-mini-btn', {
          onclick: function () { state.editing = null; state.formError = ''; m.redraw() }
        }, 'Cancel'),
        m('button.ethnic-groups-edit-btn.primary', {
          onclick: function () { saveForm(vnode) }
        }, 'Save group')
      ])
    ])
  }
  function groupMeta(group) {
    var regions = 0
    var macros = 0
    var conditions = group.conditions || []
    for (var i = 0; i < conditions.length; i++) {
      if (conditions[i].kind === 'macro') macros++
      else regions++
    }
    var parts = []
    if (regions) parts.push(regions + ' region' + (regions === 1 ? '' : 's'))
    if (macros) parts.push(macros + ' macro-region' + (macros === 1 ? '' : 's'))
    if (!parts.length) parts.push('No conditions')
    if (group.onlySelected) parts.push('only')
    return parts.join(' \u00b7 ')
  }

  function renderManager(vnode) {
    var state = vnode.state
    if (!state.showManager || !state.groups) return null

    var head = m('.ethnic-groups-manager-head', [
      m('.ethnic-groups-manager-title', 'Ethnic groups'),
      m('button.ethnic-groups-mini-btn', {
        onclick: function () { openAddForm(vnode) }
      }, 'Add group'),
      m('button.ethnic-groups-mini-btn.ethnic-groups-icon-btn', {
        title: 'Import ethnic groups',
        onclick: function () { importEthnicGroups(vnode) }
      }, [m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>'), m('span', 'Import')]),
      m('button.ethnic-groups-mini-btn.ethnic-groups-icon-btn', {
        title: 'Export ethnic groups',
        onclick: function () { exportEthnicGroups(vnode) }
      }, [m.trust('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'), m('span', 'Export')])
    ])

    var message = state.managerMessage
      ? m('.ethnic-groups-manager-message' + (state.managerError ? '.error' : ''), state.managerMessage)
      : null

    if (state.editing) return m('.ethnic-groups-manager', [head, message, renderForm(vnode)])

    var body
    if (!state.groups.length) {
      body = m('.ethnic-groups-manager-empty', 'No groups yet.')
    } else {
      body = m('.ethnic-groups-manager-list', state.groups.map(function (group, index) {
        return m('.ethnic-groups-manager-row', { key: group.id || index }, [
          m('.ethnic-groups-manager-name', group.label),
          m('.ethnic-groups-manager-meta', groupMeta(group)),
          m('button.ethnic-groups-mini-btn', {
            onclick: function () { openEditForm(vnode, index) }
          }, 'Edit'),
          m('button.ethnic-groups-mini-btn.danger', {
            onclick: function () { deleteGroup(vnode, index) }
          }, 'Remove')
        ])
      }))
    }

    return m('.ethnic-groups-manager', [head, message, body])
  }

  // ------------------------------------------------------------------ view

  function ensureConfig(vnode, version) {
    var state = vnode.state
    if (state.configVersion === version) return
    state.configVersion = version
    state.config = null
    state.groups = null
    state.custom = false
    state.error = null
    state.page = 1
    state.ruleIndex = 0
    state.showManager = false
    state.editing = null
    state.formError = ''
    state.managerMessage = ''
    state.managerError = false
    state.availableRegions = null
    state.availableMacros = null
    state.regionMacros = null
    state.availableRegionsVersion = null
    state.availableRegionsLoading = false

    loadVersionGroups(version).then(function (data) {
      if (state.configVersion !== version) return
      state.groups = data.groups
      state.custom = data.custom
      state.config = groupsToConfig(version, data.groups)
      if (typeof m !== 'undefined') m.redraw()
    }).catch(function (err) {
      if (state.configVersion !== version) return
      state.error = err && err.message || String(err)
      if (typeof m !== 'undefined') m.redraw()
    })
  }

  var View = {
    oninit: function (vnode) {
      vnode.state.config = null
      vnode.state.configVersion = null
      vnode.state.groups = null
      vnode.state.custom = false
      vnode.state.error = null
      vnode.state.page = 1
      vnode.state.ruleIndex = 0
      vnode.state.showManager = false
      vnode.state.editing = null
      vnode.state.formError = ''
      vnode.state.managerMessage = ''
      vnode.state.managerError = false
      vnode.state.availableRegions = null
      vnode.state.availableMacros = null
      vnode.state.regionMacros = null
      vnode.state.availableRegionsVersion = null
      vnode.state.availableRegionsLoading = false
    },

    view: function (vnode) {
      var attrs = vnode.attrs || {}
      var state = vnode.state
      var matches = attrs.matches || []
      var version = String(attrs.version || '2026')
      ensureConfig(vnode, version)

      var versions = (attrs.versions || []).map(String)
      if (versions.indexOf(version) === -1) versions.unshift(version)

      var versionControl = versions.length > 1
        ? m('select.ethnic-groups-version', {
            value: version,
            onchange: function (e) {
              if (attrs.onVersionChange) attrs.onVersionChange(e.target.value)
            }
          }, versions.map(function (v) { return m('option', { value: v }, v) }))
        : m('span.ethnic-groups-badge', version)

      var canManage = !!state.groups
      function head(sub) {
        return m('.ethnic-groups-head', [
          sub ? m('.ethnic-groups-sub', sub) : null,
          m('.ethnic-groups-head-actions', [
            canManage ? m('button.ethnic-groups-edit-btn', {
              onclick: function () { toggleManager(vnode) }
            }, state.showManager ? 'Done' : 'Edit groups') : null,
            versionControl
          ])
        ])
      }

      if (state.error) {
        return m('.ethnic-groups', [
          head(),
          m('.ethnic-groups-empty', 'No ethnic group rules are available for ' + version + '.')
        ])
      }

      if (!state.config || state.configVersion !== version) {
        return m('.ethnic-groups', [
          head(),
          m('.spinner', [m('.spinner-ring'), m('.spinner-text', 'Loading ' + version + ' rules\u2026')])
        ])
      }

      var result = classifyCached(matches, attrs.sessionMatches, state.config, attrs.dataVersion, version)
      var manager = renderManager(vnode)

      if (!result.checked) {
        return m('.ethnic-groups', [
          head(),
          manager,
          m('.ethnic-groups-empty', [
            m('div', 'No complete ' + version + ' ethnicity estimates for this profile yet.'),
            m('div', { style: { marginTop: '6px', fontSize: '11px', color: '#475569' } },
              'Fetch this profile with the ' + version + ' region version to group its matches.')
          ])
        ])
      }

      if (!result.matched) {
        return m('.ethnic-groups', [
          head(),
          manager,
          m('.ethnic-groups-empty', state.groups && state.groups.length
            ? 'No matches currently fit these groups.'
            : 'No groups yet. Use Edit groups to add one.')
        ])
      }

      var sub = result.matched.toLocaleString() + ' match' + (result.matched === 1 ? '' : 'es')
      var groups = result.groups
      if (state.ruleIndex >= groups.length) state.ruleIndex = 0
      var selected = groups[state.ruleIndex] || groups[0]

      var tabs = groups.length > 1 ? m('.ethnic-groups-rule-tabs', groups.map(function (group, idx) {
        return m('button.ethnic-groups-rule-tab' + (idx === state.ruleIndex ? '.active' : ''), {
          key: group.rule.id || idx,
          onclick: function () {
            state.ruleIndex = idx
            state.page = 1
            m.redraw()
          }
        }, [
          m('span', group.label),
          m('span.ethnic-groups-rule-tab-count', group.matches.length.toLocaleString())
        ])
      })) : null

      var totalPages = Math.max(1, Math.ceil(selected.matches.length / PAGE_SIZE))
      if (state.page > totalPages) state.page = totalPages
      var start = (state.page - 1) * PAGE_SIZE
      var pageItems = selected.matches.slice(start, start + PAGE_SIZE)

      var list = m('.ethnic-groups-match-list', pageItems.map(function (item) {
        return renderMatch(item, selected.label, attrs)
      }))

      var pager = totalPages > 1 ? pagination(state.page, totalPages, function (page) {
        state.page = page
        m.redraw()
      }) : null

      return m('.ethnic-groups', [head(sub), manager, tabs, list, pager])
    }
  }

  window.AncestryEthnicGroups = {
    View: View,
    classify: classify,
    regionsFor: regionsFor
  }
})()
