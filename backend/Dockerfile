# CourtHub backend image (Spring Boot). Build from the backend folder:
#   docker build -t courthub-backend backend
# The release workflow runs the tests before building, so the build here skips them.

FROM eclipse-temurin:21-jdk AS build
WORKDIR /src
COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN chmod +x mvnw && ./mvnw -B -ntp -q dependency:go-offline
COPY src src
RUN ./mvnw -B -ntp -q -DskipTests package \
 && cp target/courthub-backend-*.jar /src/app.jar

FROM eclipse-temurin:21-jre
RUN groupadd --system courthub && useradd --system --gid courthub --no-create-home courthub
WORKDIR /app
COPY --from=build /src/app.jar app.jar
USER courthub
ENV SPRING_PROFILES_ACTIVE=prod \
    BACKEND_BIND=0.0.0.0 \
    BACKEND_PORT=8080 \
    JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75 -XX:+ExitOnOutOfMemoryError"
EXPOSE 8080
# The port opens once database migrations have run and the app has started.
HEALTHCHECK --interval=10s --timeout=3s --start-period=90s --retries=3 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/8080' || exit 1
# Extra arguments are passed to the app, e.g. `docker compose run --rm backend --break-glass=you@example.com`.
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
