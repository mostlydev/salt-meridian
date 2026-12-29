import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

function run(command:string, ...args:string[]) {
  return spawnSync(process.execPath,['src/cli.ts',command,'scenarios/eleventh-bell.json',...args],{encoding:'utf8',timeout:30000});
}
test('simulator and tuner return structured, explicitly inconclusive small samples',()=>{
  for(const command of ['simulate','tune']) {
    const args=['--matches','3','--workers','1'];
    if(command==='tune')args.push('--steps','0','--final','3');
    const result=run(command,...args);
    assert.equal(result.status,1,result.stderr);
    const output=JSON.parse(result.stdout);
    const report=output.report??output;
    assert.equal(report.conclusive,false);
    assert.equal(report.ok,false);
    assert.equal(report.overall.matches,27);
    if(command==='tune')assert.equal(output.scenario.id,'the-eleventh-bell');
  }
});
test('worker limits are checked before launching a simulation',()=>{
  const result=run('simulate','--workers','4');
  assert.equal(result.status,2);
  assert.match(result.stderr,/workers/);
})
