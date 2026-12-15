import fs from 'node:fs'
import path from 'node:path'

export const MARKER_REL = '.superpowers/sdd/run-phase.json'

/**
 * @typedef {{
 *   plan: string, phase: string, ledger: string, startedAt: string,
 *   status: 'running' | 'done' | 'stopped', stopReason?: string
 * }} Marker
 */

const STATUSES = ['running', 'done', 'stopped']

/** @param {string} projectDir */
export function markerPath(projectDir) {
  return path.join(projectDir, ...MARKER_REL.split('/'))
}

/**
 * @param {string} projectDir
 * @returns {{ state: 'none' } | { state: 'corrupt' } | { state: 'ok', marker: Marker }}
 */
export function readMarker(projectDir) {
  let raw
  try {
    raw = fs.readFileSync(markerPath(projectDir), 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return { state: 'none' }
    return { state: 'corrupt' }
  }
  try {
    const marker = JSON.parse(raw)
    if (!marker || typeof marker !== 'object' || !STATUSES.includes(marker.status)) {
      return { state: 'corrupt' }
    }
    return { state: 'ok', marker }
  } catch {
    return { state: 'corrupt' }
  }
}

/**
 * @param {string} projectDir
 * @param {Marker} marker
 */
export function writeMarker(projectDir, marker) {
  const target = markerPath(projectDir)
  const dir = path.dirname(target)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.run-phase.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.writeFileSync(tmp, JSON.stringify(marker, null, 2) + '\n')
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
    throw err
  }
}

/** @param {string} projectDir */
export function isRunActive(projectDir) {
  const r = readMarker(projectDir)
  return r.state === 'corrupt' || (r.state === 'ok' && r.marker.status === 'running')
}
