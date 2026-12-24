package com.courthub.config;

import com.courthub.auth.JwtService;
import com.courthub.tenant.TenantService;
import com.courthub.web.AuthFilter;
import com.courthub.web.BodyLimitFilter;
import com.courthub.web.InternalKeyFilter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextHolderFilter;

/**
 * The backend sits behind the Express gateway, which owns browser concerns (cookies, CSRF checks, rate limits,
 * security headers). Here: refuse anything that doesn't come from the gateway, then identify the user.
 * Authorisation is checked per endpoint with Auth.require(...) because it depends on the user's business.
 */
@Configuration
public class SecurityConfig {

  @Bean
  public SecurityFilterChain filterChain(HttpSecurity http, AppProperties props, JwtService jwt, JdbcClient jdbc, TenantService tenants) throws Exception {
    return http
        .csrf(AbstractHttpConfigurer::disable)
        .httpBasic(AbstractHttpConfigurer::disable)
        .formLogin(AbstractHttpConfigurer::disable)
        .logout(AbstractHttpConfigurer::disable)
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .authorizeHttpRequests(a -> a.anyRequest().permitAll())
        .addFilterBefore(new InternalKeyFilter(props.internalKey()), SecurityContextHolderFilter.class)
        .addFilterBefore(new BodyLimitFilter(), SecurityContextHolderFilter.class)
        .addFilterAfter(new AuthFilter(jwt, jdbc, tenants), SecurityContextHolderFilter.class)
        .build();
  }

  @Bean
  public PasswordEncoder passwordEncoder() {
    return new BCryptPasswordEncoder();
  }
}
