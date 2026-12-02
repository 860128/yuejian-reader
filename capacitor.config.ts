import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.yuejian.reader',
  appName: '阅见',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  }
};

export default config;
