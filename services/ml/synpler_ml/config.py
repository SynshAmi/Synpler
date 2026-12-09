from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="ML_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8765
    allowed_origins: str = "http://localhost:5173"
    device: str = "auto"
    default_model: str = "htdemucs"
    segment_sec: float | None = None
    shifts: int = 0
    overlap: float = 0.25
    max_duration_sec: int = 600
    max_upload_mb: int = 200
    max_queue: int = 5
    work_dir: str = "./.work"
    result_ttl_sec: int = 3600
    api_token: str = ""
    benchmark_file: str = "bench/results.json"


settings = Settings()
