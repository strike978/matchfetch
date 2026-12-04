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
    var regions = Array.isArray(g.regions) ? g.regions.map(String).filter(Boolean) : []
    if (!regions.length) return null
    var min = Number(g.min)
    if (isNaN(min)) min = 0
    min = Math.max(0, Math.min(100, min))
    return {
      id: String(g.id || ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7))),
      label: String(g.label || '').trim() || 'Group',
      min: min,
      regions: regions,
      onlyGroup: !!g.onlyGroup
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

  function clearStoredGroups(version) {
    try { window.localStorage.removeItem(storageKey(version)) } catch (e) { }
  }

  // Convert a packaged rule config into the simpler editable group shape.
  // The editor supports one "region set + minimum %" requirement per group,
  // which is how all of the current rules are built.
  function configToGroups(config) {
    var groups = []
    var rules = config.rules || []
    var categories = config.categories || {}
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i]
      if (!rule) continue
      var must = rule.must && rule.must[0]
      if (!must) continue
      var regions = []
      var min = must.min != null ? Number(must.min) : 0
      if (must.category && categories[must.category]) {
        regions = (categories[must.category].keys || []).slice()
      } else if (must.region) {
        regions = [String(must.region)]
      }
      if (!regions.length) continue
      var only = rule.only || []
      var onlyGroup = !!(must.category && only.length === 1 && only[0] === must.category)
      groups.push({
        id: String(rule.id || ('g_' + i)),
        label: String(rule.label || rule.id || ('Group ' + (i + 1))),
        min: isNaN(min) ? 0 : min,
        regions: regions.map(String),
        onlyGroup: onlyGroup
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
      if (!g || !g.label || !g.regions || !g.regions.length) continue
      var catId = 'group_' + (g.id || i)
      config.categories[catId] = { label: g.label, keys: g.regions.slice() }
      config.rules.push({
        id: 'rule_' + (g.id || i),
        label: g.label,
        description: (g.min || 0) + '%+ ' + g.label + (g.onlyGroup ? ' and no other ancestry' : ''),
        must: [{ category: catId, min: g.min != null ? g.min : 0 }],
        only: g.onlyGroup ? [catId] : []
      })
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

  function byCmDesc(a, b) {
    var ca = a && a.relationship && a.relationship.sharedCentimorgans || 0
    var cb = b && b.relationship && b.relationship.sharedCentimorgans || 0
    return cb - ca
  }

  function matchesRule(rule, byKey, categoryTotals, macroTotals, total, config, index) {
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
      if (cond.min != null && pct < cond.min) return false
      if (cond.max != null && pct > cond.max) return false
    }

    var only = rule.only
    if (only && only.length) {
      var outsideMax = rule.outsideMax != null ? rule.outsideMax : 0
      var allowed = {}
      for (var a = 0; a < only.length; a++) allowed[only[a]] = true
      for (var key in byKey) {
        if (!Object.prototype.hasOwnProperty.call(byKey, key)) continue
        if (byKey[key] <= outsideMax) continue
        var cats = index.byKey[key] || []
        var ok = false
        for (var c = 0; c < cats.length; c++) {
          if (allowed[cats[c]]) { ok = true; break }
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
      }

      if (!(total > 0) || total < minTotal) continue
      checked++

      for (var r = 0; r < rules.length; r++) {
        if (matchesRule(rules[r], byKey, categoryTotals, macroTotals, total, config, index)) {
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
      state.availableRegionsLoading = false
      return
    }

    state.availableRegions = null
    state.availableRegionsLoading = true
    loadRegionList(version, vnode.attrs).then(function (list) {
      if (state.availableRegionsVersion !== version) return
      state.availableRegions = list.length ? list : collectAvailableRegions(vnode.attrs.sessionMatches, version)
      state.availableRegionsLoading = false
      if (typeof m !== 'undefined') m.redraw()
    }).catch(function () {
      if (state.availableRegionsVersion !== version) return
      state.availableRegions = collectAvailableRegions(vnode.attrs.sessionMatches, version)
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
      state.regionSearch = ''
    }
    m.redraw()
  }

  function openAddForm(vnode) {
    var state = vnode.state
    state.editing = { index: -1, label: '', min: 90, onlyGroup: true, regions: {} }
    state.formError = ''
    state.regionSearch = ''
    ensureAvailableRegions(vnode)
    m.redraw()
  }

  function openEditForm(vnode, index) {
    var state = vnode.state
    var group = state.groups && state.groups[index]
    if (!group) return
    var selected = {}
    for (var i = 0; i < group.regions.length; i++) selected[String(group.regions[i])] = true
    state.editing = {
      index: index,
      label: group.label,
      min: group.min,
      onlyGroup: group.onlyGroup,
      regions: selected
    }
    state.formError = ''
    state.regionSearch = ''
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
    var min = Number(form.min)
    var regionKeys = []
    for (var key in form.regions) {
      if (form.regions[key]) regionKeys.push(key)
    }

    if (!label) { state.formError = 'Enter a group name.'; m.redraw(); return }
    if (isNaN(min) || min < 0 || min > 100) { state.formError = 'Minimum % must be between 0 and 100.'; m.redraw(); return }
    if (!regionKeys.length) { state.formError = 'Select at least one region.'; m.redraw(); return }

    var group = {
      id: form.index >= 0 && state.groups[form.index]
        ? state.groups[form.index].id
        : ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
      label: label,
      min: min,
      regions: regionKeys,
      onlyGroup: !!form.onlyGroup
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

  function resetGroups(vnode) {
    var state = vnode.state
    var version = String(vnode.attrs.version || '2026')
    if (!window.confirm('Restore the default groups for ' + version + '?')) return

    clearStoredGroups(version)
    delete configPromises[version]
    loadDefaultConfig(version).then(function (config) {
      if (state.configVersion !== version) return
      state.groups = configToGroups(config)
      state.config = groupsToConfig(version, state.groups)
      state.custom = false
      state.editing = null
      state.formError = ''
      state.showManager = true
      state.page = 1
      state.ruleIndex = 0
      m.redraw()
    }).catch(function () {
      state.formError = 'Could not restore the default groups.'
      m.redraw()
    })
  }

  function renderForm(vnode) {
    var state = vnode.state
    var form = state.editing
    var allRegions = (state.availableRegions || []).slice()
    var known = {}
    for (var i = 0; i < allRegions.length; i++) known[allRegions[i].key] = true
    for (var selectedKey in form.regions) {
      if (form.regions[selectedKey] && !known[selectedKey]) {
        allRegions.push({ key: selectedKey, name: selectedKey })
        known[selectedKey] = true
      }
    }

    var query = String(state.regionSearch || '').toLowerCase()
    var regions = allRegions.filter(function (r) {
      return !query || r.name.toLowerCase().indexOf(query) !== -1
    })

    var selectedCount = 0
    for (var key in form.regions) if (form.regions[key]) selectedCount++

    var regionBody
    if (state.availableRegionsLoading && !allRegions.length) {
      regionBody = m('.ethnic-groups-manager-empty', 'Loading regions\u2026')
    } else if (!regions.length) {
      regionBody = m('.ethnic-groups-manager-empty', allRegions.length ? 'No regions match your search.' : 'No regions available for this version.')
    } else {
      regionBody = regions.map(function (r) {
        return m('label.ethnic-groups-region-check', { key: r.key }, [
          m('input', {
            type: 'checkbox',
            checked: !!form.regions[r.key],
            onchange: function (e) { form.regions[r.key] = e.target.checked; m.redraw() }
          }),
          m('span', r.name)
        ])
      })
    }

    return m('.ethnic-groups-form', [
      m('.ethnic-groups-form-row', [
        m('label.ethnic-groups-field', [
          m('span.ethnic-groups-field-label', 'Group name'),
          m('input.ethnic-groups-input', {
            value: form.label,
            placeholder: 'e.g. Sephardic Jewish',
            oninput: function (e) { form.label = e.target.value }
          })
        ]),
        m('label.ethnic-groups-field', [
          m('span.ethnic-groups-field-label', 'Minimum %'),
          m('input.ethnic-groups-input', {
            type: 'number', min: 0, max: 100, value: form.min,
            oninput: function (e) { form.min = e.target.value }
          })
        ])
      ]),
      m('label.ethnic-groups-check', [
        m('input', {
          type: 'checkbox',
          checked: form.onlyGroup,
          onchange: function (e) { form.onlyGroup = e.target.checked; m.redraw() }
        }),
        'Only count matches with no other ancestry'
      ]),
      m('.ethnic-groups-field', [
        m('span.ethnic-groups-field-label', 'Regions (' + selectedCount + ' selected)'),
        m('input.ethnic-groups-input', {
          placeholder: 'Search regions\u2026',
          value: state.regionSearch,
          oninput: function (e) { state.regionSearch = e.target.value; m.redraw() }
        }),
        m('.ethnic-groups-region-list', regionBody)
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

  function renderManager(vnode) {
    var state = vnode.state
    if (!state.showManager || !state.groups) return null

    var head = m('.ethnic-groups-manager-head', [
      m('.ethnic-groups-manager-title', 'Ethnic groups'),
      m('button.ethnic-groups-mini-btn', {
        onclick: function () { openAddForm(vnode) }
      }, 'Add group'),
      state.custom ? m('button.ethnic-groups-mini-btn', {
        onclick: function () { resetGroups(vnode) }
      }, 'Reset') : null
    ])

    if (state.editing) return m('.ethnic-groups-manager', [head, renderForm(vnode)])

    var body
    if (!state.groups.length) {
      body = m('.ethnic-groups-manager-empty', 'No groups yet.')
    } else {
      body = m('.ethnic-groups-manager-list', state.groups.map(function (group, index) {
        return m('.ethnic-groups-manager-row', { key: group.id || index }, [
          m('.ethnic-groups-manager-name', group.label),
          m('.ethnic-groups-manager-meta', [
            (group.min || 0) + '%+ \u00b7 ',
            group.regions.length + ' region' + (group.regions.length === 1 ? '' : 's')
          ]),
          m('button.ethnic-groups-mini-btn', {
            onclick: function () { openEditForm(vnode, index) }
          }, 'Edit'),
          m('button.ethnic-groups-mini-btn.danger', {
            onclick: function () { deleteGroup(vnode, index) }
          }, 'Remove')
        ])
      }))
    }

    return m('.ethnic-groups-manager', [head, body])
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
    state.regionSearch = ''
    state.availableRegions = null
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
      vnode.state.regionSearch = ''
      vnode.state.availableRegions = null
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
