package com.courthub.config;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import java.io.File;
import java.io.IOException;
import javax.sql.DataSource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;

/**
 * Development and tests only: runs a real PostgreSQL server inside the JVM, so nobody has to install
 * PostgreSQL to work on CourtHub. Data is kept in {@code courthub.embedded-db.data-dir} between restarts.
 * Production uses the "prod" profile and a real PostgreSQL via DATABASE_URL.
 */
@Configuration
@Profile("embedded-db")
public class EmbeddedDatabaseConfig {
  private static final Logger log = LoggerFactory.getLogger(EmbeddedDatabaseConfig.class);

  @Bean(destroyMethod = "close")
  public EmbeddedPostgres embeddedPostgres(AppProperties props) throws IOException {
    var builder = EmbeddedPostgres.builder().setPort(props.embeddedDb().port());
    String dir = props.embeddedDb().dataDir();
    if (dir != null && !dir.isBlank()) {
      File data = new File(dir).getAbsoluteFile();
      data.mkdirs();
      builder.setDataDirectory(data).setCleanDataDirectory(false);
    }
    EmbeddedPostgres pg = builder.start();
    log.info("Embedded PostgreSQL running on port {} (data: {})", pg.getPort(), dir == null || dir.isBlank() ? "temporary" : dir);
    return pg;
  }

  @Bean
  public DataSource dataSource(EmbeddedPostgres pg) {
    return pg.getPostgresDatabase();
  }
}
