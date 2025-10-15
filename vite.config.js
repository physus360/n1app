//import { defineConfig } from 'vite'
//import react from '@vitejs/plugin-react'

// https://vite.dev/config/

// vite.config.js
//export default {
//  base: '/N1/',
//};

//export default defineConfig({
//  plugins: [react()],
//})
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/N1/',          // subfolder deploy
  plugins: [react()],    // React + JSX support
  build: { sourcemap: false }
})
