import {defineConfig} from 'vite';
export default defineConfig({
  define:{'process.env.NODE_ENV':'"production"'},
  build:{outDir:'../static/agent_workspace',emptyOutDir:true,lib:{entry:'src/main.tsx',formats:['iife'],name:'DSWorkspaceBundle',fileName:()=>'workspace.js',cssFileName:'style'},cssCodeSplit:false,rolldownOptions:{onwarn(w,handler){if(w.code!=='MODULE_LEVEL_DIRECTIVE')handler(w);}}}
});
