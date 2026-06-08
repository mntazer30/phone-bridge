module.exports = {
  apps: [{
    name             : 'phone-bridge',
    script           : 'server/index.js',
    cwd              : '/opt/phone-bridge',
    instances        : 1,
    autorestart      : true,
    watch            : false,
    max_memory_restart: '512M',
    restart_delay    : 3000,
    env: {
      NODE_ENV : 'production',
      PORT     : 3000,
    },
    out_file  : '/var/log/phone-bridge/out.log',
    error_file: '/var/log/phone-bridge/error.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
  }],
};
