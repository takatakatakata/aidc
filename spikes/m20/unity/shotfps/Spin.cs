// M20 写しの fps の試作：回して、毎コマ描くものを変える
using UnityEngine;

public class Spin : MonoBehaviour
{
    public float speed = 20;
    void Update() => transform.Rotate(0, speed * Time.deltaTime, 0);
}
