import net from 'node:net';
import {join} from 'node:path';
let input=Buffer.alloc(0);
function reply(data) {
  const buf=Buffer.from(data),header=Buffer.alloc(4);
  header.writeUInt32LE(buf.length);
  process.stdout.write(Buffer.concat([header,buf]),()=>process.exit(0));
}
process.stdin.on('data',chunk=>{
  input=Buffer.concat([input,chunk]);
  if(input.length<4 || input.length<4+input.readUInt32LE())return;
  process.stdin.pause();
  const message=JSON.parse(input.subarray(4).toString());
  if(message.cmd==='transfer'){
    import('./transfer.mjs').then(api=>api.transfer(message.groups))
      .then(result=>reply(JSON.stringify(result))).catch(()=>reply('{"ok":false}'));
    return;
  }
  const socket=net.createConnection(join(import.meta.dirname,'../service.sock'));
  let output='';
  socket.setEncoding('utf8').on('data',s=>output+=s).on('end',()=>reply(output))
    .on('error',()=>reply('{"ok":false}')).setTimeout(8000,()=>process.exit(1));
  socket.end(input.subarray(4));
});
