import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createMatch} from '../../src/engine/index.ts'
import {chooseMove} from '../../src/bots/index.ts'
import {distance} from '../../src/scenario/hex.ts'
import first from '../../scenarios/first.json' with {type:'json'}

test('a public refuge can change an allied move, without reading another seat',()=>{
  const m=createMatch(first,{seed:19})
  for(let i=0;i<2;i++)m.apply(m.active,{type:'endTurn'})
  const view=m.view('flyer')
  const pos=view.units.find(u=>u.seat==='flyer').at
  const legal=m.legalMoves('flyer')
  const original=chooseMove(view,legal)
  const move=legal.find(x=>x.type==='move'&&JSON.stringify(x)!==JSON.stringify(original))
  const at=move.path[0]
  view.sites.push({at,kind:'town',state:'intact',stateKnown:true,id:'signal',name:'Signal'})
  view.sightings.push({round:view.round,text:'Signal located.',at})
  const response=chooseMove(view,legal)
  assert.equal(response.type,'move')
  assert.ok(distance(response.path[0],at)<distance(pos,at))
  assert.notDeepEqual(original,response)
})

test('allies follow recent public fire markers regardless of the field report wording', () => {
  const m = createMatch(first, { seed: 19 });
  for (let i = 0; i < 2; i++) m.apply(m.active, { type: 'endTurn' });
  const view = m.view('flyer');
  view.own.steps = [];
  const legal = m.legalMoves('flyer');
  const move = legal.find(x => x.type === 'move');
  const at = move.path[0];
  for (const kind of ['target', 'barrage']) {
    view.sightings = [{ round: view.round, text: 'Public signal', at, combat: { kind, tiles: [at], hits: [] } }];
    assert.deepEqual(chooseMove(view, legal), move);
  }
});
