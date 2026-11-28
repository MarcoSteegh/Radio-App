// Lightweight pre-merge secret scan. Runs on tracked and untracked text files so a secret
// cannot be committed even when GitHub secret scanning is not enabled for the
// repository. This is a backstop, not a replacement for provider-side scanning.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const KNOWN_SECRET_PATTERNS = [
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['OpenAI key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
]

const ASSIGNMENT_PATTERN =
  /(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*["']?([A-Za-z0-9+/_=-]{24,})["']?/gi
const PLACEHOLDER = /^(?:change|example|placeholder|dummy|sample|test|your|xxx|todo|foo|bar)/i
const SKIP_FILES = new Set(['.env.example'])
const SKIP_EXTENSIONS = /\.(?:png|jpe?g|gif|ico|svg|woff2?|ttf|pdf|zip|gz|lock)$/i
// Test fixtures deliberately contain dummy credentials; known token formats are
// still checked there, but the entropy heuristic would only produce noise.
function isTestFixture(file) {
  return /(?:^|\/)(?:__tests__|e2e|test)\//.test(file) || /\.(?:test|spec)\./.test(file)
}

function shannonEntropy(value) {
  const counts = new Map()
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / value.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

// Include untracked files so a secret is caught before it is ever staged.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)

const findings = []
for (const file of files) {
  if (SKIP_FILES.has(file) || SKIP_EXTENSIONS.test(file)) continue
  let content
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  if (content.includes('\0')) continue

  const lines = content.split(/\r?\n/)
  lines.forEach((line, index) => {
    for (const [label, pattern] of KNOWN_SECRET_PATTERNS) {
      if (pattern.test(line)) findings.push({ file, line: index + 1, label })
    }

    if (isTestFixture(file)) return

    for (const match of line.matchAll(ASSIGNMENT_PATTERN)) {
      const value = match[1]
      if (PLACEHOLDER.test(value)) continue
      if (shannonEntropy(value) < 3.6) continue
      findings.push({ file, line: index + 1, label: 'high-entropy credential assignment' })
    }
  })
}

if (findings.length > 0) {
  console.error('Possible committed secrets:')
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.line} — ${finding.label}`)
  }
  process.exit(1)
}

console.log(`Secret scan clean (${files.length} files).`)
