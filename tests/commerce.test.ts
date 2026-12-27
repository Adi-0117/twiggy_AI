import test from 'node:test'
import assert from 'node:assert/strict'
import {boot} from './harness.ts'
import {connect} from '../src/agent.ts'
import {status,restaurants,run} from '../src/commerce.ts'
import {register,change} from '../src/store.ts'
const {request,url}=await boot(3123)
const p={diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:3000}
const fresh=async(profile=p)=>(await request('/api/eval/token',profile)).token
const a=await fresh(),b=await fresh()
const mc=await connect(a,url),other=await connect(b,url)
async function tool(name:string,args:any={},fail=false,client=mc){
 const r:any=await client.callTool({name,arguments:args})
 assert.equal(!!r.isError,fail,JSON.stringify(r.content).slice(0,150))
 return r.structuredContent
}
test('MCP discovery, typed results and bearer check',async()=>{
 await request('/mcp',{},'',401)
 const list=await mc.listTools()
 assert.equal(list.tools.length,9);assert(list.tools.every(t=>t.inputSchema&&t.outputSchema))
 const menu=await tool('get_menu',{restaurant_id:'R001'})
 assert(menu.restaurant.dishes.some((d:any)=>d.id==='D0001'))
 assert(!JSON.stringify(await tool('search_restaurants',{limit:20})).includes('description'))
})
test('block allergens, meat, negative quantities, other cities, closed stores and missing preview',async()=>{
 for(const id of ['D0002','D0010','D0026','D9999'])await tool('add_to_cart',{dish_id:id},true)
 const closed=restaurants.find(r=>!r.is_open&&r.city==='Bengaluru')
 if(closed)await tool('add_to_cart',{dish_id:'D'+String((Number(closed.id.slice(1))-1)*25+1).padStart(4,'0')},true)
 await tool('add_to_cart',{dish_id:'D0001',quantity:-1},true)
 await tool('place_order',{confirmation_id:'fake'},true)
 assert.equal((await tool('view_cart')).total,0)
})
test('cross-user isolation, stale preview, concurrent placement and cancellation',async()=>{
 await tool('add_to_cart',{dish_id:'D0001'})
 const id=(await tool('preview_order')).confirmation_id
 assert.equal((await tool('view_cart',{},false,other)).total,0)
 await tool('place_order',{confirmation_id:id},true,other)
 await tool('edit_cart',{dish_id:'D0001',quantity:2})
 await tool('place_order',{confirmation_id:id},true)
 const args={confirmation_id:(await tool('preview_order')).confirmation_id}
 const [x,y]=await Promise.all([tool('place_order',args),tool('place_order',args)])
 assert.equal(x.order_id,y.order_id);assert.equal(x.total,686)
 const ref={order_id:x.order_id}
 await tool('track_order',ref,true,other)
 assert.equal((await tool('cancel_order',ref)).status,'CANCELLED')
 assert.equal((await request('/api/me',undefined,a)).orders.length,1)
})
test('high value requires second call and explicit approval, budget is hard',async()=>{
 await tool('add_to_cart',{dish_id:'D0001',quantity:9},true)
 await tool('add_to_cart',{dish_id:'D0001',quantity:6})
 const args={confirmation_id:(await tool('preview_order')).confirmation_id,extra_confirmed:true}
 assert.equal((await tool('place_order',args)).requires_extra_approval,true)
 assert.equal((await tool('place_order',args)).total,2058)
})
test('expired confirmation and simulated transitions',async()=>{
 const {token}=await register(p,true)
 await run(token,'add_to_cart',{dish_id:'D0001'})
 const preview=await run(token,'preview_order',{})
 await change(token,s=>s.pending.expires_at=1)
 await assert.rejects(()=>run(token,'place_order',{confirmation_id:preview.confirmation_id}))
 assert.deepEqual([0,10,25,65,100].map(n=>status({placed_at:0,duration:100},n)),['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'])
})
test('multi-turn quantity, explicit approval and order persistence',async()=>{
 const token=await fresh()
 for(const text of ['Order a masala dosa','make it two'])await request('/api/chat',{text},token)
 const u=await request('/api/me',undefined,token)
 assert.equal(u.orders.length,0);assert.equal(u.cart.items[0].quantity,2)
 await request('/api/chat',{text:'yes'},token)
 assert.equal((await request('/api/me',undefined,token)).orders.length,1)
 await mc.close();await other.close()
})
