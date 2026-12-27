using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Portcullis.PamProxyService.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class InitialCreate : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterDatabase()
                .Annotation("MySQL:Charset", "utf8mb4");

            migrationBuilder.CreateTable(
                name: "jit_access_requests",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "char(36)", nullable: false),
                    RequesterId = table.Column<Guid>(type: "char(36)", nullable: false),
                    TargetType = table.Column<string>(type: "varchar(32)", maxLength: 32, nullable: false),
                    TargetResource = table.Column<string>(type: "varchar(256)", maxLength: 256, nullable: false),
                    VaultSecretId = table.Column<Guid>(type: "char(36)", nullable: false),
                    Justification = table.Column<string>(type: "varchar(512)", maxLength: 512, nullable: false),
                    Status = table.Column<string>(type: "varchar(32)", maxLength: 32, nullable: false),
                    RequestedDurationMinutes = table.Column<int>(type: "int", nullable: false),
                    IsBreakGlass = table.Column<bool>(type: "tinyint(1)", nullable: false),
                    ApproverId = table.Column<Guid>(type: "char(36)", nullable: true),
                    ApprovedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: true),
                    ExpiresAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: true),
                    RevokedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: true),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_jit_access_requests", x => x.Id);
                })
                .Annotation("MySQL:Charset", "utf8mb4");

            migrationBuilder.CreateTable(
                name: "pam_session_events",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "char(36)", nullable: false),
                    SessionId = table.Column<Guid>(type: "char(36)", nullable: false),
                    SequenceNumber = table.Column<long>(type: "bigint", nullable: false),
                    TimestampUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: false),
                    EventType = table.Column<string>(type: "varchar(32)", maxLength: 32, nullable: false),
                    PayloadText = table.Column<string>(type: "longtext", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_pam_session_events", x => x.Id);
                })
                .Annotation("MySQL:Charset", "utf8mb4");

            migrationBuilder.CreateTable(
                name: "pam_sessions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "char(36)", nullable: false),
                    JitRequestId = table.Column<Guid>(type: "char(36)", nullable: false),
                    UserId = table.Column<Guid>(type: "char(36)", nullable: false),
                    TargetType = table.Column<string>(type: "varchar(32)", maxLength: 32, nullable: false),
                    TargetResource = table.Column<string>(type: "varchar(256)", maxLength: 256, nullable: false),
                    StartedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: false),
                    EndedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: true),
                    TerminationReason = table.Column<string>(type: "varchar(64)", maxLength: 64, nullable: true),
                    RecordingHashSha256 = table.Column<string>(type: "varchar(64)", maxLength: 64, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_pam_sessions", x => x.Id);
                })
                .Annotation("MySQL:Charset", "utf8mb4");

            migrationBuilder.CreateTable(
                name: "pam_targets",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "char(36)", nullable: false),
                    Name = table.Column<string>(type: "varchar(128)", maxLength: 128, nullable: false),
                    TargetType = table.Column<string>(type: "varchar(32)", maxLength: 32, nullable: false),
                    Description = table.Column<string>(type: "varchar(512)", maxLength: 512, nullable: true),
                    Host = table.Column<string>(type: "varchar(253)", maxLength: 253, nullable: true),
                    Port = table.Column<int>(type: "int", nullable: true),
                    Account = table.Column<string>(type: "varchar(128)", maxLength: 128, nullable: true),
                    VaultSecretId = table.Column<Guid>(type: "char(36)", nullable: true),
                    ConfigJson = table.Column<string>(type: "json", nullable: false),
                    IsEnabled = table.Column<bool>(type: "tinyint(1)", nullable: false),
                    Version = table.Column<int>(type: "int", nullable: false),
                    CreatedBy = table.Column<Guid>(type: "char(36)", nullable: true),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: false),
                    UpdatedAtUtc = table.Column<DateTimeOffset>(type: "datetime", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_pam_targets", x => x.Id);
                })
                .Annotation("MySQL:Charset", "utf8mb4");

            migrationBuilder.CreateIndex(
                name: "IX_jit_access_requests_RequesterId_Status",
                table: "jit_access_requests",
                columns: new[] { "RequesterId", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_jit_access_requests_Status_ExpiresAtUtc",
                table: "jit_access_requests",
                columns: new[] { "Status", "ExpiresAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_pam_session_events_SessionId_SequenceNumber",
                table: "pam_session_events",
                columns: new[] { "SessionId", "SequenceNumber" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_pam_sessions_JitRequestId",
                table: "pam_sessions",
                column: "JitRequestId");

            migrationBuilder.CreateIndex(
                name: "IX_pam_sessions_UserId_StartedAtUtc",
                table: "pam_sessions",
                columns: new[] { "UserId", "StartedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_pam_targets_IsEnabled_TargetType_Name",
                table: "pam_targets",
                columns: new[] { "IsEnabled", "TargetType", "Name" });

            migrationBuilder.CreateIndex(
                name: "IX_pam_targets_Name",
                table: "pam_targets",
                column: "Name",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "jit_access_requests");

            migrationBuilder.DropTable(
                name: "pam_session_events");

            migrationBuilder.DropTable(
                name: "pam_sessions");

            migrationBuilder.DropTable(
                name: "pam_targets");
        }
    }
}
