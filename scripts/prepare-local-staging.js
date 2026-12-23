"use strict";
// Prepare an EMPTY Supabase CLI project from the reviewed schema-only history.
// Never use an existing linked project. No production rows, keys or remote URLs.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const target=path.resolve(process.argv[2]||"");
assert.notEqual(target,root,"Use a fresh temporary staging directory outside the repository");
const supabase=path.join(target,"supabase");
assert.ok(!fs.existsSync(path.join(supabase,".temp","project-ref")),"Refusing a linked Supabase project");
const migrations=path.join(supabase,"migrations");
fs.mkdirSync(migrations,{recursive:true});assert.deepEqual(fs.readdirSync(migrations),[],"Refusing nonempty migrations directory");
fs.copyFileSync(path.join(root,"backend/test-support/staging/initial-schema.sql"),path.join(migrations,"20261111050000_initial_schema.sql"));
for(const name of fs.readdirSync(path.join(root,"backend/migrations")).filter(n=>n.endsWith(".sql")).sort()){
 const normalized=name.replace(/^(\d{3})_/,(m,n)=>"20261112000"+n+"_");
 fs.copyFileSync(path.join(root,"backend/migrations",name),path.join(migrations,normalized));
}
const config=path.join(supabase,"config.toml");
let text=fs.readFileSync(config,"utf8");
// Adjust only the auth section produced by the pinned CLI init.
text=text.replace(/^site_url\s*=.*$/m,'site_url = "http://127.0.0.1:3200"').replace(/^additional_redirect_urls\s*=.*$/m,'additional_redirect_urls = ["http://127.0.0.1:3200/signup.html"]');
assert.match(text,/site_url = "http:\/\/127\.0\.0\.1:3200"/);
assert.match(text,/additional_redirect_urls = \["http:\/\/127\.0\.0\.1:3200\/signup.html"\]/);
assert.ok(!/^\s*\[auth\.email\.template\.invite\]\s*$/m.test(text),"Unexpected existing custom template");
text+='\n[auth.email.template.invite]\nsubject = "BizInsight staging invitation"\ncontent_path = "./supabase/templates/invite.html"\n';
fs.writeFileSync(config,text);
fs.mkdirSync(path.join(supabase,"templates"),{recursive:true});
fs.writeFileSync(path.join(supabase,"templates/invite.html"),'<html><body><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&amp;type=invite">Activate BizInsight staging employee</a></body></html>\n');
console.log("Prepared "+fs.readdirSync(migrations).length+" migrations for an isolated local Supabase stack.");
