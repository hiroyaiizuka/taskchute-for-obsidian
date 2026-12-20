// Jest environment that records, for every test case, which istanbul
// statements it executed. Used by scripts/test-redundancy (coverage view).
// Output: one JSON per test file under $PER_TEST_COVERAGE_DIR.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TestEnvironment } = require('jest-environment-jsdom');

function snapshot(cov) {
  const out = {};
  for (const [file, data] of Object.entries(cov || {})) out[file] = { ...data.s };
  return out;
}

class PerTestCoverageEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.testPath = context.testPath;
    this.records = {};
    this.before = null;
  }

  name(test) {
    const parts = [];
    for (let t = test; t && t.parent; t = t.parent) parts.unshift(t.name);
    return parts.join(' ');
  }

  async handleTestEvent(event) {
    if (event.name === 'test_start') {
      this.before = snapshot(this.global.__coverage__);
    } else if (event.name === 'test_done') {
      const cov = this.global.__coverage__ || {};
      const hit = [];
      for (const [file, data] of Object.entries(cov)) {
        const prev = (this.before && this.before[file]) || {};
        for (const [id, n] of Object.entries(data.s)) {
          if (n > (prev[id] || 0)) hit.push(`${path.relative(process.cwd(), file)}:${id}`);
        }
      }
      const key = this.name(event.test);
      this.records[key] = { failed: event.test.errors.length > 0, hit };
    }
  }

  async teardown() {
    const dir = process.env.PER_TEST_COVERAGE_DIR;
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      const rel = path.relative(process.cwd(), this.testPath);
      const id = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ file: rel, tests: this.records }));
    }
    await super.teardown();
  }
}

module.exports = PerTestCoverageEnvironment;
