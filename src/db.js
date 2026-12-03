var DB = (function() {
    var db = new Dexie('MatchFetch');
    db.version(1).stores({
        Ancestry: 'guid',
    });
    db.version(2).stores({
        Ancestry: 'guid',
        TwentyThreeAndMe: 'guid',
    });
    // Matches live in their own tables. A profile record used to embed every
    // match, so a 200k-match profile meant every read (or one-match update)
    // cloned a huge object. Splitting keeps profile reads tiny and lets a
    // single match be read/updated on its own.
    db.version(3).stores({
        Ancestry: 'guid',
        TwentyThreeAndMe: 'guid',
        AncestryMatches: '[guid+sampleId], guid',
        TwentyThreeAndMeMatches: '[guid+sampleId], guid',
    }).upgrade(function(tx) {
        _migrationProgress = { doneProfiles: 0, totalProfiles: 0, doneMatches: 0, lastPaint: 0, failed: false }
        scheduleMigrationOverlay()
        return splitStoredMatches(tx.table('Ancestry'), tx.table('AncestryMatches'), _migrationProgress)
            .then(function() {
                return splitStoredMatches(tx.table('TwentyThreeAndMe'), tx.table('TwentyThreeAndMeMatches'), _migrationProgress);
            }).then(function() {
                hideMigrationOverlay();
            }, function(err) {
                _migrationProgress.failed = true;
                hideMigrationOverlay();
                throw err;
            });
    });

    function table(provider) {
        return provider === '23andme' ? db.TwentyThreeAndMe : db.Ancestry;
    }

    function matchesTable(provider) {
        return provider === '23andme' ? db.TwentyThreeAndMeMatches : db.AncestryMatches;
    }

    function matchKey(guid, sampleId) { return [guid, String(sampleId)]; }

    var _migrationOverlay = null
    var _migrationOverlayTimer = null
    var _migrationProgress = { doneProfiles: 0, totalProfiles: 0, doneMatches: 0, lastPaint: 0, failed: false }

    function canShowMigrationOverlay() {
        return typeof document !== 'undefined' && document && document.body && typeof document.createElement === 'function'
    }

    function updateMigrationOverlay(force) {
        if (!_migrationOverlay) return
        var now = Date.now()
        if (!force && now - _migrationProgress.lastPaint < 120) return
        _migrationProgress.lastPaint = now
        try {
            var p = _migrationProgress
            var label = 'Preparing your local data\u2026'
            if (p.totalProfiles > 0) {
                var cur = Math.min(p.doneProfiles + 1, p.totalProfiles)
                label = 'Profile ' + cur + ' of ' + p.totalProfiles
            }
            if (p.doneMatches > 0) label += ' \u2014 ' + p.doneMatches.toLocaleString() + ' matches updated'
            var textEl = typeof document.getElementById === 'function' ? document.getElementById('mfMigrationText') : null
            if (textEl) textEl.textContent = label
        } catch (e) { }
    }

    function showMigrationOverlay() {
        if (!canShowMigrationOverlay() || _migrationOverlay) return
        try {
            var el = document.createElement('div')
            el.id = 'mfMigrationOverlay'
            el.innerHTML = '<div style="position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,.84);backdrop-filter:blur(3px);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e2e8f0">' +
                '<div style="width:min(430px,90vw);background:#0f172a;border:1px solid #1e293b;border-radius:14px;padding:22px 24px;box-shadow:0 20px 60px rgba(0,0,0,.55);text-align:center">' +
                '<div style="width:42px;height:42px;margin:0 auto 14px;border:3px solid #1e293b;border-top-color:#3b82f6;border-radius:50%;animation:mfspin .9s linear infinite"></div>' +
                '<div style="font-size:16px;font-weight:700;margin-bottom:6px">Updating MatchFetch data</div>' +
                '<div style="font-size:12px;line-height:1.5;color:#94a3b8">This one-time upgrade keeps very large match lists fast. Please keep this tab open.</div>' +
                '<div id="mfMigrationText" style="margin-top:12px;font-size:12px;font-weight:600;color:#cbd5e1">Preparing your local data\u2026</div>' +
                '<div style="height:4px;background:#1e293b;border-radius:4px;overflow:hidden;margin-top:10px"><div style="height:100%;width:30%;background:#3b82f6;border-radius:4px;animation:mfmig 1.4s ease-in-out infinite"></div></div>' +
                '<style>@keyframes mfspin{to{transform:rotate(360deg)}}@keyframes mfmig{0%{margin-left:-35%}100%{margin-left:105%}}</style>' +
                '</div></div>'
            document.body.appendChild(el)
            _migrationOverlay = el
            updateMigrationOverlay(true)
        } catch (e) { }
    }

    function scheduleMigrationOverlay() {
        if (!canShowMigrationOverlay() || _migrationOverlay || _migrationOverlayTimer) return
        _migrationOverlayTimer = setTimeout(function () {
            _migrationOverlayTimer = null
            showMigrationOverlay()
        }, 250)
    }

    function hideMigrationOverlay() {
        if (_migrationOverlayTimer) {
            clearTimeout(_migrationOverlayTimer)
            _migrationOverlayTimer = null
        }
        if (_migrationOverlay) {
            try {
                if (_migrationOverlay.parentNode) _migrationOverlay.parentNode.removeChild(_migrationOverlay)
            } catch (e) { }
            _migrationOverlay = null
        }
    }

    function rowFromMatch(guid, sampleId, match) {
        var row = {};
        if (match) {
            for (var k in match) {
                if (Object.prototype.hasOwnProperty.call(match, k)) row[k] = match[k];
            }
        }
        row.guid = guid;
        row.sampleId = String(sampleId);
        return row;
    }

    function matchFromRow(row) {
        var sid = row.sampleId;
        delete row.guid;
        delete row.sampleId;
        return { sampleId: sid, match: row };
    }

    function migrateMatch(m) {
        if (m && m.regions && Array.isArray(m.regions)) {
            var v = String(m.version || '2025');
            var arr = m.regions;
            m.regions = {};
            m.regions[v] = arr;
        }
        return m;
    }

    function bulkPutChunks(tbl, rows, size) {
        size = size || 2000;
        var i = 0;
        function next() {
            if (i >= rows.length) return Promise.resolve();
            var chunk = rows.slice(i, i + size);
            i += size;
            return tbl.bulkPut(chunk).then(next);
        }
        return next();
    }

    function ensureProfile(tbl, guid) {
        return tbl.get(guid).then(function(rec) {
            if (!rec) {
                rec = { guid: guid };
            } else if (rec.matches !== undefined) {
                delete rec.matches;
            } else {
                return;
            }
            return tbl.put(rec);
        });
    }

    function splitStoredMatches(profilesTbl, matchesTbl, progress) {
        progress = progress || _migrationProgress;
        return profilesTbl.toCollection().primaryKeys().then(function(profileKeys) {
            progress.totalProfiles += profileKeys.length;
            updateMigrationOverlay();
            var pi = 0;
            function nextProfile() {
                if (pi >= profileKeys.length) return Promise.resolve();
                var guid = profileKeys[pi++];
                return profilesTbl.get(guid).then(function(rec) {
                    if (!rec || !rec.matches) {
                        progress.doneProfiles++;
                        updateMigrationOverlay();
                        return;
                    }
                    var keys = Object.keys(rec.matches);
                    var i = 0;
                    function nextChunk() {
                        if (i >= keys.length) {
                            delete rec.matches;
                            return profilesTbl.put(rec).then(function() {
                                progress.doneProfiles++;
                                updateMigrationOverlay();
                            });
                        }
                        var chunkKeys = keys.slice(i, i + 2000);
                        i += 2000;
                        var rows = [];
                        for (var k = 0; k < chunkKeys.length; k++) {
                            var sid = chunkKeys[k];
                            var m = rec.matches[sid];
                            if (!m) continue;
                            rows.push(rowFromMatch(guid, sid, migrateMatch(m)));
                        }
                        progress.doneMatches += rows.length;
                        updateMigrationOverlay();
                        return matchesTbl.bulkPut(rows).then(nextChunk);
                    }
                    return nextChunk();
                }).then(nextProfile);
            }
            return nextProfile();
        });
    }

    function readFileInChunks(file, onText, onEnd, onError) {
        var CHUNK = 4 * 1024 * 1024;
        var offset = 0;
        var decoder = new TextDecoder('utf-8');
        function next() {
            if (offset >= file.size) { onEnd(); return; }
            var end = Math.min(offset + CHUNK, file.size);
            var last = end >= file.size;
            var slice = file.slice(offset, end);
            offset = end;
            var reader = new FileReader();
            reader.onload = function() {
                try { onText(decoder.decode(reader.result, { stream: !last })); setTimeout(next, 0); }
                catch (e) { onError(e); }
            };
            reader.onerror = function() { onError(reader.error || new Error('Could not read file')); };
            reader.readAsArrayBuffer(slice);
        }
        next();
    }

    function makeStreamParser(onElement, onError) {
        var buf = '';
        var pos = 0;
        var mode = 'outer';
        var section = null;
        var outerDepth = 0;
        var rel = 0;
        var inString = false;
        var escaped = false;
        var elemStart = -1;
        var keyStart = -1;
        var expectArray = false;
        var sawSection = false;
        var stopped = false;

        function process(text) {
            if (stopped) return;
            buf += text;
            var n = buf.length;
            while (pos < n) {
                var c = buf[pos];
                if (inString) {
                    if (escaped) escaped = false;
                    else if (c === '\\') escaped = true;
                    else if (c === '"') {
                        inString = false;
                        if (mode === 'outer' && keyStart !== -1) {
                            var key = buf.substring(keyStart, pos);
                            keyStart = -1;
                            if (key === 'ancestry' || key === 'twentyThreeAndMe') {
                                section = key === 'ancestry' ? 'ancestry' : 'twentyThreeAndMe';
                                sawSection = true;
                                expectArray = true;
                            }
                        }
                    }
                    pos++;
                    continue;
                }
                if (c === '"') {
                    inString = true;
                    if (mode === 'outer' && outerDepth === 1) keyStart = pos + 1;
                    pos++;
                    continue;
                }
                if (expectArray) {
                    if (c === '[') { mode = 'array'; rel = 0; expectArray = false; }
                    pos++;
                    continue;
                }
                if (mode === 'array') {
                    if (c === '{') { if (rel === 0 && elemStart === -1) elemStart = pos; rel++; }
                    else if (c === '[') { rel++; }
                    else if (c === '}') {
                        rel--;
                        if (rel === 0 && elemStart !== -1) {
                            var raw = buf.substring(elemStart, pos + 1);
                            elemStart = -1;
                            try { onElement(section, raw); }
                            catch (e) { onError(e); stopped = true; return; }
                        }
                    }
                    else if (c === ']') {
                        rel--;
                        if (rel < 0) { mode = 'outer'; section = null; rel = 0; expectArray = false; }
                    }
                    pos++;
                    continue;
                }
                if (c === '{' || c === '[') {
                    if (c === '[' && outerDepth === 0) { mode = 'array'; section = 'array'; sawSection = true; rel = 0; }
                    else outerDepth++;
                }
                else if (c === '}' || c === ']') { outerDepth--; if (outerDepth < 0) outerDepth = 0; }
                pos++;
            }
            var keep = pos - 128;
            if (keep < 0) keep = 0;
            if (elemStart !== -1 && elemStart < keep) keep = elemStart;
            if (keyStart !== -1 && keyStart < keep) keep = keyStart;
            if (keep > 0) {
                buf = buf.substring(keep);
                pos -= keep;
                if (elemStart !== -1) elemStart -= keep;
                if (keyStart !== -1) keyStart -= keep;
            }
        }

        function isComplete() {
            return !stopped && mode === 'outer' && outerDepth === 0 && rel === 0 &&
                elemStart === -1 && keyStart === -1 && !expectArray && sawSection;
        }
        return { process: process, isComplete: isComplete };
    }

    function parseRecord(section, raw) {
        var rec = JSON.parse(raw);
        if (!rec || !rec.guid) return null;
        return { rec: rec, target: section === 'array' ? (rec.provider === '23andme' ? 'twentyThreeAndMe' : 'ancestry') : section };
    }

    function validateExport(file) {
        return new Promise(function(resolve, reject) {
            var total = 0;
            var scanner = makeStreamParser(function(section, raw) {
                try { if (parseRecord(section, raw)) total++; }
                catch (e) { throw new Error('Corrupt record in export file'); }
            }, function(e) { reject(e); });
            readFileInChunks(file, scanner.process, function() {
                if (!scanner.isComplete()) { reject(new Error('Invalid format: expected an export file')); return; }
                resolve(total);
            }, function(e) { reject(e); });
        });
    }

    function getCurrentRegions(m) {
        var r = m && m.regions;
        if (!r) return null;
        if (Array.isArray(r)) return r;
        var keys = Object.keys(r);
        return keys.length ? r[keys[keys.length - 1]] : null;
    }

    function normalizeJourneys(branches) {
        var out = [];
        if (!branches || !branches.length) return out;
        for (var bi = 0; bi < branches.length; bi++) {
            var b = branches[bi];
            if (!b || !b.id) continue;
            var comms = [];
            if (b.communities && b.communities.length) {
                for (var ci = 0; ci < b.communities.length; ci++) {
                    var c = b.communities[ci];
                    if (!c || !c.id) continue;
                    comms.push({ id: c.id, displayName: c.displayName || null, connection: c.connection || null, connectionPercent: c.connectionPercent != null ? c.connectionPercent : null });
                }
            }
            out.push({ id: b.id, displayName: b.displayName || null, connection: b.connection || null, connectionPercent: b.connectionPercent != null ? b.connectionPercent : null, communities: comms });
        }
        return out;
    }

    function mergeMatchData(existing, matchList, profiles, ethnicity, communities) {
        if (!existing) existing = { guid: '', matches: {} };
        if (matchList) {
            for (var mi = 0; mi < matchList.length; mi++) {
                var m = matchList[mi];
                if (!m || !m.sampleId) continue;
                var r = m.relationship || {};
                var em = existing.matches[m.sampleId] || {};
                existing.matches[m.sampleId] = {
                    relationship: { sharedCentimorgans: r.sharedCentimorgans || null, numSharedSegments: r.numSharedSegments || null, meiosis: r.meiosis || null },
                    matchClusterCode: m.matchClusterCode || null,
                    tags: m.tags ? m.tags : (em.tags || null),
                    createdDate: m.createdDate || null,
                    matchName: em.matchName || null,
                    matchNameInitials: em.matchNameInitials || null,
                    displayGender: em.displayGender || null,
                    photoUrl: em.photoUrl || null,
                    regions: em.regions || null,
                    journeys: em.journeys || null
                };
            }
        }
        if (profiles) {
            var pKeys = Object.keys(profiles);
            for (var pi = 0; pi < pKeys.length; pi++) {
                var sid = pKeys[pi];
                var p = profiles[sid];
                if (!p) continue;
                var em = existing.matches[sid] || {};
                em.matchName = p.matchName || null;
                em.matchNameInitials = p.matchNameInitials || null;
                em.displayGender = p.displayGender || null;
                em.photoUrl = p.photoUrl || null;
                existing.matches[sid] = em;
            }
        }
        if (ethnicity) {
            var eKeys = Object.keys(ethnicity);
            for (var ei = 0; ei < eKeys.length; ei++) {
                var sid = eKeys[ei];
                var eth = ethnicity[sid];
                if (!eth) continue;
                var em = existing.matches[sid] || {};
                var regions = [];
                if (eth.regions) {
                    for (var ri = 0; ri < eth.regions.length; ri++) {
                        var r = eth.regions[ri];
                        regions.push({ color: r.color, key: r.key, displayName: r.displayName || null, lowerConfidence: r.lowerConfidence, macroRegionKey: r.macroRegionKey, percentage: r.percentage, upperConfidence: r.upperConfidence });
                    }
                }
                if (eth.version) {
                    if (!em.regions || Array.isArray(em.regions)) em.regions = {};
                    em.regions[String(eth.version)] = regions;
                } else {
                    em.regions = regions;
                }
                existing.matches[sid] = em;
            }
        }
        if (communities) {
            var cKeys = Object.keys(communities);
            for (var ci = 0; ci < cKeys.length; ci++) {
                var sid = cKeys[ci];
                var com = communities[sid];
                if (!com) continue;
                var em = existing.matches[sid] || {};
                var branches = [];
                if (com.branches) {
                    for (var bi = 0; bi < com.branches.length; bi++) {
                        var b = com.branches[bi];
                        var comms = [];
                        if (b.communities) {
                            for (var cci = 0; cci < b.communities.length; cci++) {
                                var co = b.communities[cci];
                                comms.push({ id: co.id, displayName: co.displayName || null, connection: co.connection, connectionPercent: co.connectionPercent });
                            }
                        }
                        branches.push({ id: b.id, displayName: b.displayName || null, connection: b.connection, connectionPercent: b.connectionPercent, communities: comms });
                    }
                }
                em.journeys = branches;
                existing.matches[sid] = em;
            }
        }
        return existing;
    }

    function streamTable(tbl, matchesTbl, name, isFirst, write) {
        var PAGE = 1000;
        var first = true;
        var count = 0;
        function writeRecord(rec) {
            var prefix = first ? '' : ',';
            first = false;
            var meta = {};
            var keys = Object.keys(rec);
            for (var k = 0; k < keys.length; k++) {
                if (keys[k] !== 'matches') meta[keys[k]] = rec[keys[k]];
            }
            var metaText = JSON.stringify(meta);
            count++;
            var head = prefix + metaText.substring(0, metaText.length - 1) + ',"matches":{';
            return write(head).then(function() {
                return matchesTbl.where('guid').equals(rec.guid).toArray();
            }).then(function(rows) {
                // Stream match entries in chunks. Building one JSON string for
                // a 200k-match profile exceeds V8's max string length and
                // throws "Invalid string length".
                var buf = '';
                var firstEntry = true;
                function appendEntry(sid, row) {
                    buf += (firstEntry ? '' : ',') + JSON.stringify(sid) + ':' + JSON.stringify(row);
                    firstEntry = false;
                    if (buf.length >= 512 * 1024) {
                        write(buf);
                        buf = '';
                    }
                }
                if (rows.length) {
                    for (var i = 0; i < rows.length; i++) {
                        var row = rows[i];
                        var sid = row.sampleId;
                        delete row.guid;
                        delete row.sampleId;
                        appendEntry(sid, row);
                    }
                } else if (rec.matches) {
                    // Defensive fallback for a record that still has embedded
                    // matches.
                    var legacyKeys = Object.keys(rec.matches);
                    for (var k = 0; k < legacyKeys.length; k++) appendEntry(legacyKeys[k], rec.matches[legacyKeys[k]]);
                }
                delete rec.matches;
                if (buf) write(buf);
                return write('}}');
            });
        }
        function streamKeys(keys) {
            var i = 0;
            function next() {
                if (i >= keys.length) return write(']').then(function() { return count; });
                var chunk = keys.slice(i, i + PAGE);
                i += PAGE;
                return tbl.bulkGet(chunk).then(function(records) {
                    return records.reduce(function(p, rec) {
                        if (!rec) return p;
                        return p.then(function() { return writeRecord(rec); });
                    }, Promise.resolve()).then(next);
                });
            }
            return next();
        }
        return write((isFirst ? '' : ',') + JSON.stringify(name) + ':[')
            .then(function() { return tbl.toCollection().keys(); })
            .then(streamKeys);
    }

    function exportFileName() {
        var d = new Date();
        function p(n) { return (n < 10 ? '0' : '') + n; }
        return 'matchfetch-export-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.json';
    }

    function exportDatabase() {
        var fileName = exportFileName();
        var pickerPromise = null;
        if (typeof window.showSaveFilePicker === 'function') {
            pickerPromise = window.showSaveFilePicker({
                suggestedName: fileName,
                types: [{ description: 'JSON file', accept: { 'application/json': ['.json'] } }]
            });
        }

        var buffer = '';
        var writeChain = Promise.resolve();
        var blobParts = null;
        var pickerWritable = null;

        function writer(text) {
            buffer += text;
            if (buffer.length >= 1024 * 1024) {
                var chunk = buffer;
                buffer = '';
                writeChain = writeChain.then(function() {
                    if (pickerWritable) return pickerWritable.write(chunk);
                    blobParts.push(chunk);
                });
            }
            return writeChain;
        }
        function flush() {
            if (buffer) {
                var chunk = buffer;
                buffer = '';
                writeChain = writeChain.then(function() {
                    if (pickerWritable) return pickerWritable.write(chunk);
                    blobParts.push(chunk);
                });
            }
            return writeChain;
        }
        function close() {
            return flush().then(function() {
                if (pickerWritable) return pickerWritable.close().then(function() { return 0; });
                var blob = new Blob(blobParts, { type: 'application/json' });
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url; a.download = fileName;
                document.body.appendChild(a); a.click();
                document.body.removeChild(a); URL.revokeObjectURL(url);
                return 0;
            });
        }

        var count = 0;
        if (pickerPromise) {
            pickerWritable = null;
            return pickerPromise.then(function(handle) {
                return handle.createWritable();
            }).then(function(w) {
                pickerWritable = w;
                return writer('{');
            }).then(function() {
                return streamTable(db.Ancestry, db.AncestryMatches, 'ancestry', true, writer);
            }).then(function(n) {
                count += n;
                return streamTable(db.TwentyThreeAndMe, db.TwentyThreeAndMeMatches, 'twentyThreeAndMe', false, writer);
            }).then(function(n) {
                count += n;
                return writer('}');
            }).then(function() {
                return close().then(function() { return count; });
            });
        }
        blobParts = [];
        return writer('{').then(function() {
            return streamTable(db.Ancestry, db.AncestryMatches, 'ancestry', true, writer);
        }).then(function(n) {
            count += n;
            return streamTable(db.TwentyThreeAndMe, db.TwentyThreeAndMeMatches, 'twentyThreeAndMe', false, writer);
        }).then(function(n) {
            count += n;
            return writer('}');
        }).then(function() {
            return close().then(function() { return count; });
        });
    }

    function migrateRecord(rec) {
        if (rec && rec.matches) {
            var sids = Object.keys(rec.matches);
            for (var i = 0; i < sids.length; i++) migrateMatch(rec.matches[sids[i]]);
        }
        return rec;
    }

    return {
        saveSession: function(guid, matchList, profiles, ethnicity, communities, provider) {
            var t = table(provider);
            var mt = matchesTable(provider);
            return db.transaction('rw', t, mt, function() {
                var sidSet = {};
                function addKeys(obj) {
                    if (!obj) return;
                    var keys = Object.keys(obj);
                    for (var i = 0; i < keys.length; i++) sidSet[keys[i]] = true;
                }
                if (matchList) {
                    for (var mi = 0; mi < matchList.length; mi++) {
                        if (matchList[mi] && matchList[mi].sampleId) sidSet[matchList[mi].sampleId] = true;
                    }
                }
                addKeys(profiles);
                addKeys(ethnicity);
                addKeys(communities);
                var sids = Object.keys(sidSet);
                var keys = [];
                for (var ki = 0; ki < sids.length; ki++) keys.push(matchKey(guid, sids[ki]));
                return mt.bulkGet(keys).then(function(rows) {
                    var existing = {};
                    for (var ri = 0; ri < rows.length; ri++) {
                        if (!rows[ri]) continue;
                        var parsed = matchFromRow(rows[ri]);
                        existing[parsed.sampleId] = parsed.match;
                    }
                    var data = mergeMatchData({ guid: guid, matches: existing }, matchList, profiles, ethnicity, communities);
                    var out = [];
                    var outKeys = Object.keys(data.matches);
                    for (var oi = 0; oi < outKeys.length; oi++) {
                        var m = data.matches[outKeys[oi]];
                        if (m) out.push(rowFromMatch(guid, outKeys[oi], m));
                    }
                    if (!out.length) return ensureProfile(t, guid);
                    return bulkPutChunks(mt, out).then(function() { return ensureProfile(t, guid); });
                });
            });
        },

        saveMatches: function(guid, matches, provider) {
            var t = table(provider);
            var mt = matchesTable(provider);
            return db.transaction('rw', t, mt, function() {
                var rows = [];
                if (matches) {
                    for (var mi = 0; mi < matches.length; mi++) {
                        var m = matches[mi];
                        var sid = m && (m.sampleId || m.relative_profile_id);
                        if (!sid) continue;
                        rows.push(rowFromMatch(guid, sid, m));
                    }
                }
                if (!rows.length) return ensureProfile(t, guid);
                return bulkPutChunks(mt, rows).then(function() { return ensureProfile(t, guid); });
            });
        },

        saveFetchState: function(guid, status, mode, params, nextPage, provider) {
            var t = table(provider);
            return db.transaction('rw', t, function() {
                return t.get(guid).then(function(existing) {
                    var data = existing || { guid: guid };
                    data.guid = guid;
                    delete data.matches;
                    data.fetchState = { status: status, mode: mode, params: params, nextPage: nextPage || null };
                    return t.put(data);
                });
            });
        },

        saveFetchOptions: function(guid, opts, provider) {
            var t = table(provider);
            return db.transaction('rw', t, function() {
                return t.get(guid).then(function(existing) {
                    var data = existing || { guid: guid };
                    data.guid = guid;
                    delete data.matches;
                    data.fetchOptions = opts;
                    return t.put(data);
                });
            });
        },

        setProfileName: function(guid, profileName, provider) {
            if (!profileName) return Promise.resolve();
            var t = table(provider);
            return db.transaction('rw', t, function() {
                return t.get(guid).then(function(existing) {
                    if (!existing) return;
                    delete existing.matches;
                    existing.profileName = profileName;
                    return t.put(existing);
                });
            });
        },

        toggleFavorite: function(guid, sampleId, add, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    if (!m) return;
                    if (!m.tags) m.tags = {};
                    if (add) m.tags['2'] = null;
                    else delete m.tags['2'];
                    return mt.put(m);
                });
            });
        },

        setJourneys: function(guid, sampleId, branches, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    m = m || rowFromMatch(guid, sampleId, {});
                    m.journeys = normalizeJourneys(branches);
                    return mt.put(m);
                });
            });
        },

        setMatchTag: function(guid, sampleId, tagId, add, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    if (!m) return;
                    if (!m.tags) m.tags = {};
                    if (add) m.tags[tagId] = null;
                    else delete m.tags[tagId];
                    return mt.put(m);
                });
            });
        },

        setMatchTags: function(guid, sampleId, tags, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    m = m || rowFromMatch(guid, sampleId, {});
                    m.tags = tags || {};
                    return mt.put(m);
                });
            });
        },

        setMatchClusterCode: function(guid, sampleId, code, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    m = m || rowFromMatch(guid, sampleId, {});
                    m.matchClusterCode = code || null;
                    return mt.put(m);
                });
            });
        },

        setMatchProfile: function(guid, sampleId, profile, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.get(matchKey(guid, sampleId)).then(function(m) {
                    m = m || rowFromMatch(guid, sampleId, {});
                    m.matchName = profile.matchName || null;
                    m.matchNameInitials = profile.matchNameInitials || null;
                    m.displayGender = profile.displayGender || null;
                    m.photoUrl = profile.photoUrl || null;
                    return mt.put(m);
                });
            });
        },

        removeTagFromAllMatches: function(guid, tagId, provider) {
            var mt = matchesTable(provider);
            return db.transaction('rw', mt, function() {
                return mt.where('guid').equals(guid).modify(function(m) {
                    if (m && m.tags) delete m.tags[tagId];
                });
            });
        },

        deleteFetchState: function(guid, provider) {
            var t = table(provider);
            return db.transaction('rw', t, function() {
                return t.get(guid).then(function(existing) {
                    if (!existing) return;
                    delete existing.matches;
                    delete existing.fetchState;
                    return t.put(existing);
                });
            });
        },

        deleteVersionRegions: function(guid, version, provider) {
            var mt = matchesTable(provider);
            var v = String(version);
            return db.transaction('rw', mt, function() {
                return mt.where('guid').equals(guid).modify(function(m) {
                    if (!m || !m.regions) return;
                    if (Array.isArray(m.regions)) {
                        if (String(m.version || '2025') === v) { m.regions = null; m.version = null; }
                    } else {
                        delete m.regions[v];
                        if (Object.keys(m.regions).length === 0) m.regions = null;
                    }
                });
            });
        },

        getSession: function(guid, provider) {
            var t = table(provider);
            var mt = matchesTable(provider);
            return t.get(guid).then(function(rec) {
                var session = rec || null;
                return mt.where('guid').equals(guid).toArray().then(function(rows) {
                    var matches = {};
                    for (var i = 0; i < rows.length; i++) {
                        var row = rows[i];
                        var sid = row.sampleId;
                        delete row.guid;
                        delete row.sampleId;
                        matches[sid] = row;
                    }
                    // Defensive: if a record still has embedded matches (for
                    // example an interrupted older migration), use them rather
                    // than showing an empty profile.
                    if (!rows.length && rec && rec.matches) {
                        matches = rec.matches;
                        delete rec.matches;
                    }
                    if (!session && !Object.keys(matches).length) return null;
                    session = session || { guid: guid };
                    session.matches = matches;
                    return session;
                });
            });
        },

        getAllSessions: function(provider) {
            var t = table(provider);
            var mt = matchesTable(provider);
            return Promise.all([t.toArray(), mt.toArray()]).then(function(results) {
                var list = results[0] || [];
                var rows = results[1] || [];
                var byGuid = {};
                for (var s = 0; s < list.length; s++) {
                    byGuid[list[s].guid] = {};
                    list[s].matches = byGuid[list[s].guid];
                }
                for (var i = 0; i < rows.length; i++) {
                    var row = rows[i];
                    var guid = row.guid;
                    var sid = row.sampleId;
                    delete row.guid;
                    delete row.sampleId;
                    if (!byGuid[guid]) byGuid[guid] = {};
                    byGuid[guid][sid] = row;
                }
                return list;
            });
        },

        countMatches: function(guid, provider) {
            return matchesTable(provider).where('guid').equals(guid).count();
        },

        getMatch: function(guid, sampleId, provider) {
            return matchesTable(provider).get(matchKey(guid, sampleId));
        },

        getMatchData: function(guid, sampleId, provider) {            return matchesTable(provider).get(matchKey(guid, sampleId)).then(function(m) {
                if (!m) return null;
                return {
                    profile: { matchName: m.matchName, matchNameInitials: m.matchNameInitials, displayGender: m.displayGender, photoUrl: m.photoUrl },
                    matchData: { relationship: m.relationship, matchClusterCode: m.matchClusterCode, tags: m.tags, createdDate: m.createdDate },
                    ethnicity: m.regions ? { regions: getCurrentRegions(m), regionsByVersion: m.regions } : null,
                    communities: m.journeys ? { branches: m.journeys } : null
                };
            });
        },

        getFetchState: function(guid, provider) {
            return table(provider).get(guid).then(function(r) {
                if (!r || !r.fetchState) return null;
                return { status: r.fetchState.status, mode: r.fetchState.mode, params: r.fetchState.params, nextPage: r.fetchState.nextPage };
            });
        },

        deleteSession: function(guid, provider) {
            var t = table(provider);
            var mt = matchesTable(provider);
            return db.transaction('rw', t, mt, function() {
                return Promise.all([
                    t.delete(guid),
                    mt.where('guid').equals(guid).delete()
                ]);
            });
        },

        exportDatabase: exportDatabase,

        countExport: function(file) {
            return validateExport(file);
        },

        importDatabase: function(file) {
            var BATCH = 5000;
            return validateExport(file).then(function() {
                return db.transaction('rw', db.Ancestry, db.TwentyThreeAndMe, db.AncestryMatches, db.TwentyThreeAndMeMatches, function() {
                    return Promise.all([
                        db.Ancestry.clear(),
                        db.TwentyThreeAndMe.clear(),
                        db.AncestryMatches.clear(),
                        db.TwentyThreeAndMeMatches.clear()
                    ]);
                });
            }).then(function() {
                return new Promise(function(resolve, reject) {
                    var metaBatches = { ancestry: [], twentyThreeAndMe: [] };
                    var matchBatches = { ancestry: [], twentyThreeAndMe: [] };
                    var imported = 0;
                    var writeChain = Promise.resolve();

                    function flushMeta(target) {
                        var b = metaBatches[target];
                        if (!b.length) return;
                        metaBatches[target] = [];
                        imported += b.length;
                        writeChain = writeChain.then(function() {
                            return db[target === 'twentyThreeAndMe' ? 'TwentyThreeAndMe' : 'Ancestry'].bulkPut(b);
                        });
                    }

                    function flushMatches(target) {
                        var b = matchBatches[target];
                        if (!b.length) return;
                        matchBatches[target] = [];
                        writeChain = writeChain.then(function() {
                            return db[target === 'twentyThreeAndMe' ? 'TwentyThreeAndMeMatches' : 'AncestryMatches'].bulkPut(b);
                        });
                    }

                    var scanner = makeStreamParser(function(section, raw) {
                        var parsed = parseRecord(section, raw);
                        if (!parsed) return;
                        var rec = parsed.rec;
                        delete rec.provider;
                        migrateRecord(rec);
                        var matches = rec.matches || {};
                        delete rec.matches;
                        metaBatches[parsed.target].push(rec);
                        var keys = Object.keys(matches);
                        for (var i = 0; i < keys.length; i++) {
                            var m = matches[keys[i]];
                            if (!m) continue;
                            matchBatches[parsed.target].push(rowFromMatch(rec.guid, keys[i], m));
                        }
                        if (metaBatches[parsed.target].length >= BATCH) flushMeta(parsed.target);
                        if (matchBatches[parsed.target].length >= BATCH) flushMatches(parsed.target);
                    }, function(e) { reject(e); });

                    readFileInChunks(file, scanner.process, function() {
                        flushMeta('ancestry');
                        flushMeta('twentyThreeAndMe');
                        flushMatches('ancestry');
                        flushMatches('twentyThreeAndMe');
                        writeChain.then(function() { resolve(imported); }).catch(reject);
                    }, function(e) { reject(e); });
                });
            });
        }
    };
})();
