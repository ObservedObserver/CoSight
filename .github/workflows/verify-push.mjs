// proof-ci's action only accepts pull requests. This applies its rules to a push to main: the base is the commit
// main pointed at before the push, and the policy, keys and protected paths are read from that commit.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_OUTPUT, GITHUB_REPOSITORY, PROOF_CI_DIR } = process.env;
const load = (file) => import(pathToFileURL(path.resolve(PROOF_CI_DIR, 'src', file)).href);

async function verify(check) {
    const { git, loadContext } = await load('git.js');
    const { verifyTrailer } = await load('trailer.js');
    if (GITHUB_EVENT_NAME !== 'push') throw new Error('not a push');
    const { before, after } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    if (![before, after].every((id) => /^[a-f0-9]{40}$/.test(id))) throw new Error('invalid revision');
    if (git('rev-parse', 'HEAD') !== after) throw new Error('checkout does not match the push');
    if (git('merge-base', before, after) !== before) throw new Error('main was rewritten');
    const context = loadContext(before, after, check);
    if (context.inputs.repository !== GITHUB_REPOSITORY) throw new Error('repository mismatch');
    // The signature covers the base and the final file tree, so it counts wherever the push carries it:
    // on the last commit, or on the branch commit behind a merge.
    let reason = 'no commits';
    for (const id of git('rev-list', '--max-count=50', `${before}..${after}`).split('\n').filter(Boolean)) {
        try {
            return verifyTrailer(git('show', '-s', '--no-notes', '--no-show-signature', '--format=%B', id), context);
        } catch (error) {
            if (id === after || reason === 'Expected one tree receipt') reason = error.message;
        }
    }
    throw new Error(reason);
}

let skip = false;
try {
    await verify('macos');
    skip = true;
    console.log('Verified the local macOS result');
} catch (error) {
    console.log(`Run macOS here (${String(error?.message).replace(/[^\w .,:;'"()/=-]+/g, ' ').slice(0, 300)})`);
}
appendFileSync(GITHUB_OUTPUT, `skip=${skip}\n`);
