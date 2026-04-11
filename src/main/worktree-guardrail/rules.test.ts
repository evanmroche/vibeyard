import { describe, it, expect } from 'vitest';
import { classifyCommand, classifyFileWrite, type WorktreeContext } from './rules';

const ctx: WorktreeContext = {
  worktreePath: '/proj/.vibeyard-worktrees/abc123',
  worktreeBranch: 'vibeyard/abc12345-my-session',
  baseBranch: 'main',
  projectPath: '/proj',
};

function classify(cmd: string, override?: Partial<WorktreeContext>) {
  return classifyCommand(cmd, { ...ctx, ...override });
}

describe('classifyCommand — allow (happy paths)', () => {
  it.each([
    'git status',
    'git log --oneline',
    'git diff HEAD~1',
    'git branch',
    'git branch -a',
    'git worktree list',
    'git worktree add ../other-branch feature',
    'git fetch origin',
    'git pull --rebase',
    'git merge --no-ff feature/foo',
    'git checkout feature/foo',
    'git checkout -b new-branch',
    'git switch feature/x',
    'git reset HEAD some-file',
    'git reset --soft HEAD~1',
    'git push origin HEAD',
    'git push origin feature/foo',
    'git rebase feature/foo',
    'ls -la',
    'npm test',
    'rm -rf dist',
    'rm -rf node_modules',
    'cd src && ls',
    '',
    '   ',
  ])('allows: %s', (cmd) => {
    expect(classify(cmd).kind).toBe('allow');
  });
});

describe('classifyCommand — deny (self-destruct)', () => {
  it('denies `git worktree remove .`', () => {
    expect(classify('git worktree remove .').kind).toBe('deny');
  });

  it('denies `git worktree remove` of own absolute path', () => {
    expect(classify(`git worktree remove ${ctx.worktreePath}`).kind).toBe('deny');
  });

  it('denies `git worktree remove --force` of own path', () => {
    expect(classify(`git worktree remove --force ${ctx.worktreePath}`).kind).toBe('deny');
  });

  it('denies destructive rm targeting own worktree', () => {
    expect(classify(`rm -rf ${ctx.worktreePath}`).kind).toBe('deny');
  });

  it('denies `rm -rf .` inside the worktree', () => {
    expect(classify('rm -rf .').kind).toBe('deny');
  });

  it('denies `rm -fr <container>`', () => {
    expect(classify('rm -fr /proj/.vibeyard-worktrees').kind).toBe('deny');
  });

  it('denies `git branch -D <own-branch>`', () => {
    expect(classify(`git branch -D ${ctx.worktreeBranch}`).kind).toBe('deny');
  });

  it('denies `git branch --delete --force <own-branch>`', () => {
    expect(classify(`git branch --delete --force ${ctx.worktreeBranch}`).kind).toBe('deny');
  });

  it('allows `git branch -D some-other-branch`', () => {
    expect(classify('git branch -D feature/old').kind).toBe('allow');
  });
});

describe('classifyCommand — ask (base branch risk)', () => {
  it.each([
    'git checkout main',
    'git switch main',
    'git checkout origin/main',
    'git checkout refs/heads/main',
  ])('asks on: %s', (cmd) => {
    expect(classify(cmd).kind).toBe('ask');
  });

  it('does not ask on `git checkout -- main` (file form)', () => {
    expect(classify('git checkout -- main').kind).toBe('allow');
  });

  it('asks on `git reset --hard main`', () => {
    expect(classify('git reset --hard main').kind).toBe('ask');
  });

  it('asks on `git reset --hard origin/main`', () => {
    expect(classify('git reset --hard origin/main').kind).toBe('ask');
  });

  it('allows `git reset --hard HEAD`', () => {
    expect(classify('git reset --hard HEAD').kind).toBe('allow');
  });

  it('asks on `git rebase main`', () => {
    expect(classify('git rebase main').kind).toBe('ask');
  });

  it('asks on `git push origin main`', () => {
    expect(classify('git push origin main').kind).toBe('ask');
  });

  it('asks on `git push origin HEAD:main`', () => {
    expect(classify('git push origin HEAD:main').kind).toBe('ask');
  });

  it('allows `git push origin feature/foo`', () => {
    expect(classify('git push origin feature/foo').kind).toBe('allow');
  });

  it('asks on `git worktree prune`', () => {
    expect(classify('git worktree prune').kind).toBe('ask');
  });

  it('asks when removing a sibling worktree', () => {
    expect(classify('git worktree remove ../other-sibling').kind).toBe('ask');
  });
});

describe('classifyCommand — cross-repo via cd or -C', () => {
  it('asks when `cd ../..` leads into git push to main', () => {
    const r = classify('cd ../.. && git push origin main');
    expect(r.kind).toBe('ask');
  });

  it('asks when `git -C /proj push` is used against the parent repo', () => {
    const r = classify('git -C /proj push');
    expect(r.kind).toBe('ask');
  });

  it('asks when `git -C /proj reset --hard main`', () => {
    expect(classify('git -C /proj reset --hard main').kind).toBe('ask');
  });

  it('asks on mutating verb against parent repo', () => {
    expect(classify('git -C /proj commit -m x').kind).toBe('ask');
  });

  it('allows reads against parent repo', () => {
    expect(classify('git -C /proj status').kind).toBe('allow');
    expect(classify('git -C /proj log --oneline').kind).toBe('allow');
  });

  it('denies `cd ../.. && rm -rf .vibeyard-worktrees/abc123`', () => {
    const r = classify('cd ../.. && rm -rf .vibeyard-worktrees/abc123');
    expect(r.kind).toBe('deny');
  });

  it('asks on `cd .. && git worktree prune`', () => {
    expect(classify('cd .. && git worktree prune').kind).toBe('ask');
  });
});

describe('classifyCommand — fail-open on unparseable input', () => {
  it.each([
    'git $(echo worktree) remove .',
    'eval "git worktree remove ."',
    'echo `git worktree remove .`',
    'cat <<EOF\ngit worktree remove .\nEOF',
  ])('allows: %s', (cmd) => {
    expect(classify(cmd).kind).toBe('allow');
  });

  // Regression: the unparseable short-circuit must be scoped per sub, not
  // per whole command. An unparseable tail sub used to fail-open every
  // sibling sub, letting a deny-worthy rm in the middle slip through.
  it('classifies other subs even when one is unparseable', () => {
    const r = classify('git status && rm -rf / && echo $(pwd)');
    expect(r.kind).toBe('deny');
  });

  it('fails open when every sub is unparseable', () => {
    expect(classify('echo $(foo) && eval "bar"').kind).toBe('allow');
  });
});

describe('classifyCommand — shell expansion in rm targets', () => {
  it.each([
    'rm -rf $HOME',
    'rm -rf ${HOME}',
    'rm -rf $PROJECT_ROOT',
    'rm -rf "$HOME"',
    "rm -rf '$HOME'",
    'rm -rf ~',
    'rm -rf ~/important',
    'rm -rf ~root',
  ])('escalates to ask: %s', (cmd) => {
    expect(classify(cmd).kind).toBe('ask');
  });

  it('still allows a literal $ in a filename inside the worktree', () => {
    // The $ is escaped in the argument but still technically an expansion
    // token — we choose safety (ask) over convenience here.
    expect(classify('rm -rf $weird-file').kind).toBe('ask');
  });

  it('does not escalate when the target is a plain literal', () => {
    expect(classify('rm -rf some-dir').kind).toBe('allow');
  });
});

describe('classifyCommand — rm -rf node_modules/ follows the symlink', () => {
  it('asks before rm -rf node_modules/ (trailing slash)', () => {
    expect(classify('rm -rf node_modules/').kind).toBe('ask');
  });

  it('asks before rm -rf ./node_modules/', () => {
    expect(classify('rm -rf ./node_modules/').kind).toBe('ask');
  });

  it('asks before rm -rf <absolute>/node_modules/', () => {
    expect(classify(`rm -rf ${ctx.worktreePath}/node_modules/`).kind).toBe('ask');
  });

  it('allows rm -rf node_modules (no slash — unlinks the symlink only)', () => {
    expect(classify('rm -rf node_modules').kind).toBe('allow');
  });

  it('allows rm -rf dist/ (trailing slash but not node_modules)', () => {
    expect(classify('rm -rf dist/').kind).toBe('allow');
  });
});

describe('classifyFileWrite — write-family tool guardrail', () => {
  it('allows writing to a file inside the worktree', () => {
    const r = classifyFileWrite(`${ctx.worktreePath}/src/index.ts`, ctx);
    expect(r.kind).toBe('allow');
  });

  it('allows writing with a relative path (resolved against worktree root)', () => {
    const r = classifyFileWrite('src/index.ts', ctx);
    expect(r.kind).toBe('allow');
  });

  it('denies writing to the parent project root', () => {
    const r = classifyFileWrite('/proj/src/index.ts', ctx);
    expect(r.kind).toBe('deny');
  });

  it('denies writing to a sibling worktree', () => {
    const r = classifyFileWrite('/proj/.vibeyard-worktrees/xyz/file.ts', ctx);
    expect(r.kind).toBe('deny');
  });

  it('denies writing to an arbitrary absolute path', () => {
    const r = classifyFileWrite('/etc/hosts', ctx);
    expect(r.kind).toBe('deny');
  });

  it('denies writing to /Users/.../.zshrc', () => {
    const r = classifyFileWrite('/Users/someone/.zshrc', ctx);
    expect(r.kind).toBe('deny');
  });

  it('denies writing via relative path traversal out of the worktree', () => {
    const r = classifyFileWrite('../../etc/hosts', ctx);
    expect(r.kind).toBe('deny');
  });

  it('short-circuits when worktreePath is empty (non-worktree session)', () => {
    const r = classifyFileWrite('/anywhere', {
      worktreePath: '',
      worktreeBranch: '',
      baseBranch: 'main',
      projectPath: '/proj',
    });
    expect(r.kind).toBe('allow');
  });

  it('allows empty filePath (nothing to check)', () => {
    expect(classifyFileWrite('', ctx).kind).toBe('allow');
  });
});

describe('classifyCommand — short-circuits', () => {
  it('allows everything when worktreePath is empty', () => {
    const r = classifyCommand('git worktree remove .', {
      worktreePath: '',
      worktreeBranch: 'x',
      baseBranch: 'main',
      projectPath: '/proj',
    });
    expect(r.kind).toBe('allow');
  });

  it('handles custom baseBranch correctly', () => {
    const r = classifyCommand('git checkout trunk', { ...ctx, baseBranch: 'trunk' });
    expect(r.kind).toBe('ask');
  });
});
