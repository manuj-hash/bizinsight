"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {PGlite}=require("@electric-sql/pglite");
const {record,refund}=require("../controllers/paymentController");
const {setup,admin,staff,order,order2,product}=require("../test-support/paymentFixture");
test("PostgreSQL payment lifecycle: partial/multiple, duplicates, refunds, voids, permissions, ledger and cancellation",async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(setup);
 const pay=async({actor=admin,id=order,key=randomUUID(),amount="10",method="cash",reference=null,original=null,reason=null,date="2020-01-15"}={})=>
  (await db.query("SELECT public.record_order_payment($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result",[actor,id,key,amount,method,date,reference,original,reason])).rows[0].result;
 const history=async(id=order,actor=admin)=>(await db.query("SELECT public.get_order_payment_history($1,$2) AS result",[actor,id])).rows[0].result;
 const voidPayment=async(id,reason="Entry error",orderId=order,actor=admin)=>(await db.query("SELECT public.void_order_payment($1,$2,$3,$4) AS result",[actor,orderId,id,reason])).rows[0].result;
 const cancel=()=>db.query("SELECT public.set_bizinsight_order_status($1,'cancelled','Customer cancellation',$2)",[order,admin]);
 await db.exec("SET ROLE authenticated");
 await assert.rejects(db.query("SELECT * FROM order_payments"),/permission denied/);
 await assert.rejects(pay(),/permission denied/);
 await db.exec("RESET ROLE;SET ROLE service_role");
 await assert.rejects(history(order,staff),/permission required/);
 await assert.rejects(pay({actor:staff}),/permission required/);
 assert.equal((await history()).order.payment_status,"unpaid");
 await assert.rejects(pay({amount:"100.16"}),/exceeds outstanding/);
 await assert.rejects(pay({amount:"1.001"}),/Invalid payment/);
 await assert.rejects(pay({date:"2019-12-31"}),/cannot precede order date/);
 await assert.rejects(db.query("DELETE FROM order_payments"),/permission denied/);
 await assert.rejects(pay({method:"upi"}),/Invalid payment/);
 const firstKey=randomUUID();
 // Overlapping callers against the embedded PostgreSQL engine exercise idempotency.
 // Native multi-session lock contention has a separate optional integration test.
 const [first,retry]=await Promise.all([pay({key:firstKey,amount:"40.10"}),pay({key:firstKey,amount:"40.10"})]);
 assert.equal(first.id,retry.id);assert.match(first.receipt_number,/^REC-/);
 let h=await history();assert.equal(h.order.payment_status,"partially_paid");assert.equal(h.order.outstanding,"60.05");
 await assert.rejects(pay({key:firstKey,amount:"40.11"}),/key conflict/);
 await assert.rejects(pay({key:firstKey,id:order2,amount:"40.10"}),/key conflict/);
 const second=await pay({amount:"60.05",method:"upi",reference:"SETTLED-123"});
 h=await history();assert.equal(h.order.payment_status,"paid");assert.equal(h.order.outstanding,"0.00");assert.equal(h.history.length,2);
 assert.notEqual(first.receipt_number,second.receipt_number);
 await assert.rejects(pay({id:order2,amount:"10",method:"upi",reference:"settled-123"}),/duplicate key/);
 await assert.rejects(pay({amount:"0.01"}),/exceeds outstanding/);
 await assert.rejects(cancel(),/Refund all recorded payments/);
 assert.equal((await db.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity,3);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM inventory_movements")).rows[0].n,0);
 const entryId=(await db.query("SELECT finance_entry_id FROM order_payments WHERE id=$1",[first.id])).rows[0].finance_entry_id;
 await assert.rejects(db.query("SELECT public.void_finance_entry($1,$2,'Invalid correction')",[admin,entryId]),/Use Order Payments/);
 await assert.rejects(voidPayment(first.id,"Unauthorized",order,staff),/permission required/);
 await assert.rejects(pay({original:first.id,amount:"40.11",reason:"Refund"}),/exceeds remaining/);
 await assert.rejects(pay({original:first.id,amount:"5",reason:null}),/Invalid payment/);
 await assert.rejects(pay({id:order2,original:first.id,amount:"5",reason:"Wrong order"}),/Original payment not found/);
 const r1=await pay({original:first.id,amount:"15.10",reason:"Customer cancellation"});
 assert.match(r1.receipt_number,/^REF-/);
 await assert.rejects(voidPayment(first.id),/active refunds/);
 assert.equal((await history()).order.outstanding,"15.10");
 await voidPayment(r1.id,"Refund record was incorrect");
 await voidPayment(r1.id,"Refund record was incorrect");
 assert.equal((await history()).order.payment_status,"paid");
 const r2=await pay({original:first.id,amount:"40.10",reason:"Customer cancellation"});
 await pay({original:second.id,amount:"60.05",reason:"Customer cancellation"});
 h=await history();assert.equal(h.order.payment_status,"refunded");assert.equal(h.order.net_paid,"0.00");
 await cancel();h=await history();assert.equal(h.order.outstanding,"0");assert.equal(h.order.order_status,"cancelled");
 assert.equal((await db.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity,5);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM inventory_movements")).rows[0].n,1);
 await assert.rejects(pay({amount:"1"}),/Cancelled orders/);
 await assert.rejects(voidPayment(r2.id),/invalid order balance/);
 const ledger=(await db.query("SELECT public.finance_cash_report($1,'2020-01-01','2020-01-31',0) AS result",[admin])).rows[0].result;
 assert.equal(ledger.income,"100.15");assert.equal(ledger.expenses,"100.15");assert.equal(ledger.net_cash,"0.00");
 assert.equal(ledger.total,5);assert.equal(ledger.entries.filter(x=>x.voided_at).length,1);
 // Concurrent submissions with distinct keys cannot both consume the same balance.
 const attempts=await Promise.allSettled([pay({id:order2,amount:"40"}),pay({id:order2,amount:"40"})]);
 assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(attempts.filter(x=>x.status==="rejected").length,1);
 const paid2=attempts.find(x=>x.status==="fulfilled").value;
 await voidPayment(paid2.id,"Incorrect record",order2);
 assert.equal((await history(order2)).order.payment_status,"unpaid");
 // Inject failure after finance insert: transaction leaves no orphan.
 await db.exec("RESET ROLE;ALTER TABLE order_payments ADD CHECK(receipt_number LIKE 'NEVER%') NOT VALID;SET ROLE service_role");
 const before=(await db.query("SELECT count(*)::int AS n FROM finance_entries")).rows[0].n;
 await assert.rejects(pay({id:order2,amount:"5"}),/check constraint/);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_entries")).rows[0].n,before);
 await db.exec(`RESET ROLE;INSERT INTO user_permissions VALUES ('${staff}','payments.view',true);SET ROLE service_role`);
 assert.equal((await history(order2,staff)).order.payment_status,"unpaid");await assert.rejects(pay({actor:staff,id:order2}),/permission required/);
 await db.exec("RESET ROLE;UPDATE permission_catalog SET is_active=false WHERE code='payments.view';SET ROLE service_role");
 await assert.rejects(history(order2,staff),/permission required/);
});
test("payment HTTP validation rejects malformed amounts and refund requests before calling the database",async()=>{
 for(const amount of ["0","-1","1.001","1e3",100]){
  let code=200;const res={status:n=>{code=n;return res;},json:()=>res};
  await record({params:{orderId:order},get:()=>randomUUID(),body:{amount,method:"cash",payment_date:"2020-01-15"}},res);assert.equal(code,400);
 }
 let code=200;const res={status:n=>{code=n;return res;},json:()=>res};
 await refund({params:{orderId:order,paymentId:randomUUID()},get:()=>randomUUID(),body:{amount:"1",method:"cash",payment_date:"2020-01-15"}},res);assert.equal(code,400);
});
