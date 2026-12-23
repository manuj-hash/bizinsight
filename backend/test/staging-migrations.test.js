"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {PGlite}=require("@electric-sql/pglite");
const {install,files,admin,staff,product,customer,order}=require("../test-support/stagingFixture");
test("all repository migrations upgrade a populated isolated baseline; actual RLS and grants enforce permissions",async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const applied=[];await install(db,{onMigration:name=>applied.push(name)});
 assert.deepEqual(applied,files);
 const rows=async(sql,params=[]) => (await db.query(sql,params)).rows;
 const count=async(sql,params=[])=>Number((await rows(sql,params))[0].n);
 assert.equal(await count("SELECT count(*) n FROM profiles"),2);
 assert.equal(await count("SELECT count(*) n FROM orders WHERE id=$1",[order]),1);
 assert.equal(await count("SELECT count(*) n FROM order_items WHERE order_id=$1",[order]),1);
 assert.equal(await count("SELECT count(*) n FROM private.order_line_costs"),0,"historic costs must not be invented");
 assert.equal(await count("SELECT stock_quantity n FROM products WHERE id=$1",[product]),5);
 assert.equal(await count("SELECT sum(quantity_delta) n FROM inventory_movements WHERE product_id=$1",[product]),5);
 assert.equal(await count("SELECT count(*) n FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='public' AND c.relkind='r' AND NOT relrowsecurity"),0);
 assert.equal(await count("SELECT count(*) n FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='private' AND c.relkind='r' AND NOT relrowsecurity"),0);
 const publicFunctions=await rows("SELECT proname FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname='public' AND p.prosecdef AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))");
 assert.deepEqual(publicFunctions,[],"no client-callable public SECURITY DEFINER functions");
 await db.exec("SET ROLE anon");
 await assert.rejects(rows("SELECT id FROM products"),/permission denied/);
 await assert.rejects(rows("SELECT * FROM finance_entries"),/permission denied/);
 await db.exec("RESET ROLE;SET ROLE authenticated");
 await rows("SELECT set_config('request.jwt.claim.sub',$1,false)",[staff]);
 assert.equal(await count("SELECT count(id) n FROM products"),0);
 assert.equal(await count("SELECT count(*) n FROM orders"),0);
 assert.equal(await count("SELECT count(*) n FROM profiles"),1);
 await assert.rejects(rows("UPDATE profiles SET role='admin' WHERE id=$1",[staff]),/permission denied/);
 await assert.rejects(rows("UPDATE products SET stock_quantity=999"),/permission denied/);
 await assert.rejects(rows("SELECT cost_price FROM products"),/permission denied/);
 await assert.rejects(rows("SELECT email FROM customers"),/permission denied/);
 for(const name of ["finance_entries","supplier_invoices","supplier_cash","supplier_returns","order_payments","order_returns","user_permissions","employee_compensation"]){
  await assert.rejects(rows("SELECT * FROM "+name),/permission denied/,name);
 }
 await assert.rejects(rows("SELECT public.supplier_finance_workspace($1,0)",[admin]),/permission denied/);
 await db.exec("RESET ROLE");
 await rows("INSERT INTO user_permissions(user_id,permission_code,granted_by) VALUES($1,'inventory.view',$2)",[staff,admin]);
 await db.exec("SET ROLE authenticated");
 assert.equal(await count("SELECT count(id) n FROM products"),1);
 await assert.rejects(rows("SELECT cost_price FROM products"),/permission denied/);
 await db.exec("RESET ROLE; UPDATE permission_catalog SET is_active=false WHERE code='inventory.view';SET ROLE authenticated");
 assert.equal(await count("SELECT count(id) n FROM products"),0);
 await rows("SELECT set_config('request.jwt.claim.sub',$1,false)",[admin]);
 assert.equal(await count("SELECT count(id) n FROM products"),1);
 assert.equal(await count("SELECT count(*) n FROM orders"),1);
 // Service RPCs still enforce actor permissions even though service_role bypasses RLS.
 await db.exec("RESET ROLE;SET ROLE service_role");
 await assert.rejects(rows("SELECT public.supplier_finance_workspace($1,0)",[staff]),/permission required/);
 const result=(await rows("SELECT public.supplier_finance_workspace($1,0) AS data",[admin]))[0].data;
 assert.equal(result.total,0);
 assert.equal(await count("SELECT count(*) n FROM customers WHERE id=$1",[customer]),1);
});

test("disposable CLI staging accepts commented invitation template and rejects linked project",t=>{
 const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{spawnSync}=require("node:child_process");
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"bizinsight-stage-prep-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const supabase=path.join(root,"supabase");fs.mkdirSync(supabase);
 fs.writeFileSync(path.join(supabase,"config.toml"),'[auth]\nsite_url = "http://127.0.0.1:3000"\nadditional_redirect_urls = []\n# [auth.email.template.invite]\n# subject = "Example"\n');
 const script=path.resolve(__dirname,"../../scripts/prepare-local-staging.js");
 const output=spawnSync(process.execPath,[script,root],{encoding:"utf8"});
 assert.equal(output.status,0,output.stderr);
 const config=fs.readFileSync(path.join(supabase,"config.toml"),"utf8");
 assert.equal((config.match(/^\[auth\.email\.template\.invite\]$/gm)||[]).length,1);
 assert.match(config,/site_url = "http:\/\/127\.0\.0\.1:3200"/);
 assert.ok(fs.readFileSync(path.join(supabase,"templates/invite.html"),"utf8").includes("{{ .TokenHash }}"));
 fs.mkdirSync(path.join(supabase,".temp"));fs.writeFileSync(path.join(supabase,".temp/project-ref"),"fake-linked-ref");
 const rejected=spawnSync(process.execPath,[script,root],{encoding:"utf8"});
 assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/Refusing a linked/);
});

test("fresh restrictive Supabase defaults still explicitly grant required legacy backend operations",async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const f=require("../test-support/stagingFixture");
 await db.exec(f.platform.replace(/(GRANT ALL ON (?:TABLES|SEQUENCES) TO anon,authenticated),service_role;/g,"$1;"));
 await db.exec(f.initial);await db.exec(f.seed);
 for(const name of f.files)await db.exec(f.migration(name));
 await db.exec("SET ROLE service_role");
 const profile=await db.query("SELECT id,role FROM public.profiles WHERE id=$1",[admin]);
 assert.equal(profile.rows[0].role,"admin");
 const department=await db.query("INSERT INTO public.departments(name,created_by) VALUES('New Department',$1) RETURNING id",[admin]);
 assert.ok(department.rows[0].id);
 await db.query("UPDATE public.profiles SET department_id=$2 WHERE id=$1",[staff,department.rows[0].id]);
 assert.equal((await db.query("SELECT stock_quantity FROM public.products WHERE id=$1",[product])).rows[0].stock_quantity,5);
 await assert.rejects(db.query("DELETE FROM public.orders WHERE id=$1",[order]),/permission denied/);
 await db.exec("RESET ROLE;SET ROLE authenticated");
 await assert.rejects(db.query("UPDATE public.profiles SET role='admin' WHERE id=$1",[staff]),/permission denied/);
});
