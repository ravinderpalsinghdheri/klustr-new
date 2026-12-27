const PASSWORD = "'choose-a-password'"

// For the user to run. Each account can read the statistics and no more.
export function monitoringAccount(engine: string): string {
  switch (engine) {
    case 'postgresql':
      return `CREATE ROLE db_monitor LOGIN PASSWORD ${PASSWORD} CONNECTION LIMIT 6;
GRANT pg_monitor TO db_monitor;
-- For query figures. Needs shared_preload_libraries = 'pg_stat_statements' and a restart.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`
    case 'mysql':
      return `CREATE USER 'db_monitor'@'%' IDENTIFIED BY ${PASSWORD} WITH MAX_USER_CONNECTIONS 6;
GRANT PROCESS, REPLICATION CLIENT ON *.* TO 'db_monitor'@'%';
GRANT SELECT ON performance_schema.* TO 'db_monitor'@'%';
-- Sizes of tables and databases need a right on them, for example:
GRANT SHOW VIEW ON *.* TO 'db_monitor'@'%';`
    case 'mariadb':
      return `CREATE USER 'db_monitor'@'%' IDENTIFIED BY ${PASSWORD} WITH MAX_USER_CONNECTIONS 6;
GRANT PROCESS, BINLOG MONITOR, REPLICA MONITOR ON *.* TO 'db_monitor'@'%';
GRANT SELECT ON performance_schema.* TO 'db_monitor'@'%';
GRANT SHOW VIEW ON *.* TO 'db_monitor'@'%';`
    case 'clickhouse':
      return `CREATE USER db_monitor IDENTIFIED BY ${PASSWORD} SETTINGS readonly = 1;
GRANT SELECT ON system.* TO db_monitor;`
    case 'mongodb':
      return `// In mongosh, on the primary. For a sharded cluster on a mongos, and once more on
// each shard that is monitored directly. It asks for the password.
use admin
db.createUser({ user: "db_monitor", pwd: passwordPrompt(), roles: ["clusterMonitor"] })

// On MongoDB Atlas, add the user in the Atlas console instead: Database Access,
// Add New Database User, Specific Privileges, clusterMonitor.`
    default:
      return `ACL SETUSER db_monitor on >choose-a-password ~* -@all +ping +info +client|list +client|info +client|setname +slowlog|get +config|get +cluster|info +cluster|nodes`
  }
}
