import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], server: { proxy: { '/api': {
 target:'http://127.0.0.1:8789',changeOrigin:true,
 configure(proxy){proxy.on('proxyReq',(proxyRequest,request)=>{
   if(['http://127.0.0.1:5187','http://localhost:5187'].includes(request.headers.origin??''))proxyRequest.setHeader('Origin','http://127.0.0.1:8789');
 });}
} } }, build: { target: 'es2022' }, test: { include: ['tests/**/*.test.ts'] } } as Parameters<typeof defineConfig>[0]);
