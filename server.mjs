import http from 'node:http';
import {POLICY} from './src/policy.mjs';
import {readFile} from 'node:fs/promises';
import {markets,agents,activity} from './src/demo.mjs';
const routes={'/':['index.html','text/html'],'/style.css':['style.css','text/css'],'/app.js':['app.js','text/javascript']};
const server=http.createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!=='GET'){res.writeHead(405);return res.end('Read-only prototype');}
 if(path==='/api/policy'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(POLICY));}
 if(path==='/api/demo'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({mode:'simulation',markets,agents,activity}));}
 if(!routes[path]){res.writeHead(404);return res.end('Not found');}
 try{const [file,type]=routes[path];res.setHeader('Content-Type',type+'; charset=utf-8');res.end(await readFile(new URL('./web/'+file,import.meta.url)));}catch{res.writeHead(500);res.end('Unavailable');}
});
server.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>console.log('AgentArena playground ready'));
