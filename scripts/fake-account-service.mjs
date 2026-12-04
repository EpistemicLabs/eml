#!/usr/bin/env node
// CI: a stand-in for the EML account service's sign-in and release routes, for
// the install tests. It serves the release assets of one folder to the account
// login `emla_test` only:
//
//   node scripts/fake-account-service.mjs <assets dir> <port>
//
//   POST /v1/signin {email}                202 for any email
//   POST /v1/signin/verify {email, code}   {session: emla_test} for the code 123456, else 401
//   GET /v1/releases[?channel=…]           the one release the folder holds; 401 without the login
//   GET /v1/releases/<tag>/assets/<name>   302 to the file on another host name (localhost instead
//                                          of 127.0.0.1), like the real service's redirect to GitHub
//   GET /files/<name>                      the file; 400 when an Authorization header arrives, so an
//                                          installer that sends the login on to the download host fails
import { createServer } from 'node:http'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [dir, port] = process.argv.slice(2)
if (!dir || !port) {
  console.error('usage: fake-account-service.mjs <assets dir> <port>')
  process.exit(2)
}
const LOGIN = 'emla_test'
const CODE = '123456'

const names = readdirSync(dir)
const cockpit = names.find(n => /^eml-cockpit-.+\.tgz$/.test(n))
if (!cockpit) {
  console.error(`no eml-cockpit-<version>.tgz in ${dir}`)
  process.exit(2)
}
const version = cockpit.slice('eml-cockpit-'.length, -'.tgz'.length)
const release = { version, tag: `v${version}`, prerelease: false, published_at: null, body: '', assets: names.map(name => ({ name, size: 0 })) }

// It listens on every interface: localhost, the download host, may resolve to ::1.
createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://fake')
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  if (pathname.startsWith('/files/')) {
    if (req.headers.authorization) return send(400, { error: 'login_sent_to_download_host' })
    const name = pathname.slice('/files/'.length)
    if (!names.includes(name)) return send(404, { error: 'not_found' })
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    return res.end(readFileSync(join(dir, name)))
  }
  if (req.method === 'POST' && pathname === '/v1/signin') return send(202, {})
  if (req.method === 'POST' && pathname === '/v1/signin/verify') {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      let code
      try { code = JSON.parse(body).code } catch { /* not JSON */ }
      if (code === CODE) send(200, { session: LOGIN })
      else send(401, { error: 'code_invalid' })
    })
    return
  }
  if (req.headers.authorization !== `Bearer ${LOGIN}`) return send(401, { error: 'unauthorized' })
  if (pathname === '/v1/releases') return send(200, { releases: [release] })
  const asset = /^\/v1\/releases\/([^/]+)\/assets\/([^/]+)$/.exec(pathname)
  if (asset && asset[1] === release.tag && names.includes(asset[2])) {
    return send(302, undefined, { location: `http://localhost:${port}/files/${asset[2]}` })
  }
  send(404, { error: 'not_found' })
}).listen(Number(port), () => console.log(`fake account service on ${port} for v${version}`))
