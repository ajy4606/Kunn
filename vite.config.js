import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,      // 포트를 5174로 고정
    host: true,      // 외부(도커 밖) 접속 허용
    strictPort: true // 5174가 사용 중이면 에러를 내고 다른 포트로 안 넘어감
  }
})