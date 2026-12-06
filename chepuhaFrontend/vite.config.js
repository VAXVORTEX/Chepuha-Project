import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const __dirname = fileURLToPath(new URL('.', import.meta.url))

function localApiPlugin() {
  return {
    name: 'chepuha-local-api',
    configureServer(server) {
      const envPath = path.resolve(__dirname, '.env.local')
      if (fs.existsSync(envPath)) {
        for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
          const m = line.match(/^([^#=]+)=(.*)$/)
          if (m && !process.env[m[1].trim()]) {
            process.env[m[1].trim()] = m[2].trim()
          }
        }
      }

      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/api/groq' && req.url !== '/api/keepalive') {
          return next()
        }

        try {
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          const rawBody = Buffer.concat(chunks).toString('utf8')
          req.body = rawBody ? JSON.parse(rawBody) : {}

          const modPath = req.url === '/api/groq'
            ? path.resolve(__dirname, 'api/groq.js')
            : path.resolve(__dirname, 'api/keepalive.js')
          const mod = await import(`file://${modPath}?t=${Date.now()}`)

          const wrappedRes = {
            statusCode: 200,
            status(code) {
              this.statusCode = code
              res.statusCode = code
              return this
            },
            json(payload) {
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify(payload))
            }
          }

          await mod.default(req, wrappedRes)
        } catch (err) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: err.message }))
        }
      })
    }
  }
}

export default defineConfig({
  plugins: [react(), localApiPlugin()],
  resolve: {
    alias: {
      '@api': path.resolve(__dirname, '../chepuhaApi'),
      '@supabase/supabase-js': path.dirname(require.resolve('@supabase/supabase-js/package.json'))
    },
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom'],
          supabase: ['@supabase/supabase-js']
        }
      }
    }
  }
})
