CREATE INDEX IF NOT EXISTS i_newsletters__archiveHost ON c_newsletters (json_extract(data, '$.archiveHost') ASC);
CREATE UNIQUE INDEX IF NOT EXISTS u_newsletters__archiveApex ON c_newsletters (json_extract(data, '$.archiveApex') ASC);
CREATE UNIQUE INDEX IF NOT EXISTS u_newsletters__archiveSubdomain ON c_newsletters (json_extract(data, '$.archiveSubdomain') ASC);
CREATE UNIQUE INDEX IF NOT EXISTS u_newsletters__archiveWww ON c_newsletters (json_extract(data, '$.archiveWww') ASC);
